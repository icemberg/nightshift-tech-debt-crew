import type { FixTask } from '../../domain/model/fix-task.ts';
import type { TaskStatus } from '../../domain/model/task-status.ts';
import { isBudgetReached, nightSpend } from '../../domain/policies/budget.ts';
import type { DiffStats, FixLimitViolation, FixLimits } from '../../domain/policies/fix-limits.ts';
import type { NoGamingPolicy, NoGamingViolation } from '../../domain/policies/no-gaming-policy.ts';
import type { TaskEvent } from '../../domain/policies/task-state-machine.ts';
import type { CodeFixer, FixOutcome } from '../../domain/ports/code-fixer.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { AttemptCommit, Workspace } from '../../domain/ports/workspace.ts';
import { retryTransient, type RetryContext } from '../retry.ts';
import { advance, fixTitle, loadTask, record, untrusted } from '../task-flow.ts';

export interface FixIssuePorts extends RetryContext {
  readonly ledger: TaskLedger;
  readonly workspace: Workspace;
  readonly fixer: CodeFixer;
}

export interface FixIssueOptions {
  readonly fixLimits: FixLimits;
  readonly noGaming: NoGamingPolicy;
  readonly maxRunUsd: number;
  readonly maxUntrustedTextChars: number;
}

export interface FixIssueInput {
  readonly key: string;
  /** The fix brief from the Scout: untrusted, truncated before it reaches the fixer. */
  readonly brief: string;
  /** Which attempt the caller means to run, from 1. A replay of a finished attempt starts none. */
  readonly attempt: number;
}

export type FixIssueOutcome =
  'COMMITTED' | 'REJECTED' | 'FAILED' | 'REFUSED' | 'BUDGET_REACHED' | 'ALREADY_DONE';

export interface FixIssueResult {
  readonly key: string;
  readonly status: TaskStatus;
  readonly outcome: FixIssueOutcome;
  readonly commitSha: string | undefined;
  readonly reason: string | undefined;
}

/**
 * Runs one fix attempt (ARCHITECTURE.md §7): prepares the branch, calls the fixer, checks the real
 * diff with FixLimits and NoGamingPolicy, and commits only a fix both accept. A rejected or failed
 * fix is reset. Idempotent: a replay finds the attempt's commit by its trailer, checks it the same
 * way and returns it, and an attempt that has already ended is never started again.
 */
export class FixIssue {
  readonly #ports: FixIssuePorts;
  readonly #options: FixIssueOptions;

  public constructor(ports: FixIssuePorts, options: FixIssueOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(input: FixIssueInput): Promise<FixIssueResult> {
    let task = await loadTask(this.#ports.ledger, input.key);
    const startable = task.status === 'QUEUED' || task.status === 'RETRYABLE';
    if (startable && task.attempts.length < input.attempt) {
      if (await this.#budgetReached()) {
        return resultOf(task, 'BUDGET_REACHED');
      }
      task = await this.#start(task);
    }
    if (task.status !== 'FIXING') {
      return resultOf(task, 'ALREADY_DONE');
    }
    return this.#fix(task, input.brief);
  }

  async #budgetReached(): Promise<boolean> {
    const spend = nightSpend(await this.#ports.runLog.readAll());
    return isBudgetReached(spend, this.#options.maxRunUsd);
  }

  async #start(task: FixTask): Promise<FixTask> {
    const now = this.#ports.clock.now();
    const queued = task.status === 'RETRYABLE' ? task.transition({ type: 'retry' }, now) : task;
    const fixing = queued.transition({ type: 'start_fix' }, now);
    const data = { attempt: fixing.attempts.length };
    await record(this.#ports, fixing, { event: 'fix.started', data });
    return fixing;
  }

  async #fix(task: FixTask, brief: string): Promise<FixIssueResult> {
    const { workspace } = this.#ports;
    const step = { name: 'workspace.prepareBranch', taskKey: task.key };
    await retryTransient(this.#ports, step, () => workspace.prepareBranch(task));
    const existing = await workspace.attemptCommit(task);
    if (existing !== undefined) {
      return this.#resume(task, existing);
    }
    const outcome = await this.#runFixer(task, brief);
    if (outcome.status === 'REFUSED') {
      return this.#refused(task, outcome.summary);
    }
    if (outcome.status !== 'COMPLETED') {
      return this.#failed(task, `The fixer ended ${outcome.status}: ${outcome.summary}`);
    }
    const diff = await workspace.diffStats(task);
    if (diff.files.length === 0) {
      return this.#failed(task, `The fixer changed no file: ${outcome.summary}`);
    }
    return this.#acceptIfClean(task, diff, () => workspace.commitFix(task, fixTitle(task)));
  }

  /**
   * Takes over a commit made before a crash. Its trailer does not prove that the crew made it, so it
   * passes both policies like a new fix.
   */
  async #resume(task: FixTask, commit: AttemptCommit): Promise<FixIssueResult> {
    if (commit.diff.files.length === 0) {
      return this.#failed(task, 'The commit found for this attempt changed no file');
    }
    return this.#acceptIfClean(task, commit.diff, () => Promise.resolve(commit.sha));
  }

  #runFixer(task: FixTask, brief: string): Promise<FixOutcome> {
    const max = this.#options.maxUntrustedTextChars;
    const feedback =
      task.lastFeedback === undefined ? undefined : untrusted(task.lastFeedback, max);
    const request = { task, brief: untrusted(brief, max), feedback };
    // A failed try may have left half an edit behind: start each new try from a clean tree.
    const beforeRetry = (): Promise<void> => this.#ports.workspace.reset(task);
    const step = { name: 'fixer.fix', taskKey: task.key, beforeRetry };
    return retryTransient(this.#ports, step, () => this.#ports.fixer.fix(request));
  }

  async #acceptIfClean(
    task: FixTask,
    diff: DiffStats,
    commit: () => Promise<string>,
  ): Promise<FixIssueResult> {
    const gaming = this.#options.noGaming.check(diff);
    const limits = this.#options.fixLimits.check(diff);
    if (gaming.length > 0 || limits.length > 0) {
      return this.#rejected(task, gaming, limits);
    }
    const changedFiles = diff.files.map((file) => file.path);
    return this.#committed(task, await commit(), changedFiles);
  }

  /** Gaming goes to a human (it tried to hide a problem); a fix over the limits is skipped. */
  async #rejected(
    task: FixTask,
    gaming: readonly NoGamingViolation[],
    limits: readonly FixLimitViolation[],
  ): Promise<FixIssueResult> {
    await this.#ports.workspace.reset(task);
    const reason = rejectionReason(gaming, limits);
    const event: TaskEvent =
      gaming.length > 0
        ? { type: 'escalate', reason }
        : { type: 'limits_exceeded', feedback: reason };
    const next = task.transition(event, this.#ports.clock.now());
    const rules = [...gaming, ...limits].map((violation) => violation.rule);
    await record(this.#ports, next, { event: 'fix.rejected', level: 'warn', data: { rules } });
    return resultOf(next, 'REJECTED');
  }

  async #failed(task: FixTask, feedback: string): Promise<FixIssueResult> {
    await this.#ports.workspace.reset(task);
    const event = {
      type: 'fix_failed',
      feedback: untrusted(feedback, this.#options.maxUntrustedTextChars),
    } as const;
    const next = advance(task, event, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'fix.failed', level: 'warn' });
    return resultOf(next, 'FAILED');
  }

  /** A model that refuses once would refuse again, so a person decides instead of a retry. */
  async #refused(task: FixTask, summary: string): Promise<FixIssueResult> {
    await this.#ports.workspace.reset(task);
    const text = `The fixer refused the task: ${summary}`;
    const reason = untrusted(text, this.#options.maxUntrustedTextChars);
    const next = task.transition({ type: 'escalate', reason }, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'fix.refused', level: 'warn' });
    return resultOf(next, 'REFUSED');
  }

  async #committed(
    task: FixTask,
    commitSha: string,
    changedFiles: readonly string[],
  ): Promise<FixIssueResult> {
    const event = { type: 'fix_committed', changedFiles, commitSha } as const;
    const next = task.transition(event, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'fix.completed', data: { commitSha, changedFiles } });
    return resultOf(next, 'COMMITTED');
  }
}

function rejectionReason(
  gaming: readonly NoGamingViolation[],
  limits: readonly FixLimitViolation[],
): string {
  const parts = [
    gaming.length > 0 ? `NoGamingPolicy: ${details(gaming)}` : '',
    limits.length > 0 ? `FixLimits: ${details(limits)}` : '',
  ];
  return parts.filter((part) => part !== '').join('. ');
}

function details(violations: readonly { readonly detail: string }[]): string {
  return violations.map((violation) => violation.detail).join('; ');
}

function resultOf(task: FixTask, outcome: FixIssueOutcome): FixIssueResult {
  return Object.freeze({
    key: task.key,
    status: task.status,
    outcome,
    commitSha: task.currentAttempt?.commitSha,
    reason: task.lastFeedback,
  });
}
