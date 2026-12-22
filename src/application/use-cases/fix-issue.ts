import type { FixTask } from '../../domain/model/fix-task.ts';
import type { TaskStatus } from '../../domain/model/task-status.ts';
import { isBudgetReached, nightSpend } from '../../domain/policies/budget.ts';
import type { DiffStats } from '../../domain/policies/fix-limits.ts';
import type { TaskEvent } from '../../domain/policies/task-state-machine.ts';
import { testFilePaths } from '../../domain/policies/test-weakening.ts';
import type { CodeFixer, FixOutcome } from '../../domain/ports/code-fixer.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { AttemptCommit, HiddenChanges, Workspace } from '../../domain/ports/workspace.ts';
import {
  reviewFix,
  reviewHiddenChanges,
  type FixPolicies,
  type FixVerdict,
} from '../fix-review.ts';
import { announceHandOver, type PullRequestUpdatePorts } from '../pull-request-updates.ts';
import { retryTransient, type RetryContext } from '../retry.ts';
import { advance, fixTitle, loadTask, record, untrusted } from '../task-flow.ts';

export interface FixIssuePorts extends RetryContext, PullRequestUpdatePorts {
  readonly ledger: TaskLedger;
  readonly workspace: Workspace;
  readonly fixer: CodeFixer;
}

export interface FixIssueOptions extends FixPolicies {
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
  /** The files the current attempt changed, once it has a commit. */
  readonly changedFiles: readonly string[];
  /** What the fixer said about the fix it has just made: untrusted, and unknown for a replay. */
  readonly summary: string | undefined;
}

/**
 * Runs one fix attempt (ARCHITECTURE.md §7): prepares the branch, calls the fixer, undoes what it changed
 * beside the diff, checks the real diff (reviewFix), and commits only a fix that passes. A rejected or
 * failed fix is reset. Idempotent: a replay finds the attempt's commit by its trailer, checks it the same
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
    const result =
      task.status === 'FIXING'
        ? await this.#fix(task, input.brief)
        : resultOf(task, 'ALREADY_DONE');
    // An earlier attempt may have left a pull request open.
    await announceHandOver(this.#ports, await loadTask(this.#ports.ledger, input.key));
    return result;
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
    const { outcome, hidden } = await this.#runFixer(task, brief);
    const hiddenVerdict = reviewHiddenChanges(hidden);
    if (hiddenVerdict.kind === 'rejected') {
      return this.#rejected(task, hiddenVerdict);
    }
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
    const result = await this.#acceptIfClean(task, diff, () =>
      workspace.commitFix(task, fixTitle(task)),
    );
    return Object.freeze({ ...result, summary: outcome.summary });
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

  /**
   * Runs the fixer between watchHiddenChanges and undoHiddenChanges, on every try, so that nothing it
   * changed beside the diff is left for the next git command; returns what all tries changed so.
   */
  async #runFixer(
    task: FixTask,
    brief: string,
  ): Promise<{ readonly outcome: FixOutcome; readonly hidden: HiddenChanges }> {
    const { workspace, fixer } = this.#ports;
    const max = this.#options.maxUntrustedTextChars;
    const feedback =
      task.lastFeedback === undefined ? undefined : untrusted(task.lastFeedback, max);
    const request = { task, brief: untrusted(brief, max), feedback };
    const found = { gitSettings: new Set<string>(), ignoredFiles: new Set<string>() };
    const tryOnce = async (): Promise<FixOutcome> => {
      await workspace.watchHiddenChanges(task);
      try {
        return await fixer.fix(request);
      } finally {
        const hidden = await workspace.undoHiddenChanges(task);
        hidden.gitSettings.forEach((path) => found.gitSettings.add(path));
        hidden.ignoredFiles.forEach((path) => found.ignoredFiles.add(path));
      }
    };
    // A failed try may have left half an edit behind: start each new try from a clean tree.
    const beforeRetry = (): Promise<void> => workspace.reset(task);
    const step = { name: 'fixer.fix', taskKey: task.key, beforeRetry };
    const outcome = await retryTransient(this.#ports, step, tryOnce);
    const hidden = { gitSettings: [...found.gitSettings], ignoredFiles: [...found.ignoredFiles] };
    return { outcome, hidden };
  }

  async #acceptIfClean(
    task: FixTask,
    diff: DiffStats,
    commit: () => Promise<string>,
  ): Promise<FixIssueResult> {
    const testFileTexts = await this.#ports.workspace.readFiles(task, testFilePaths(diff));
    const verdict = reviewFix({ issue: task.issue, diff, testFileTexts }, this.#options);
    if (verdict.kind === 'rejected') {
      return this.#rejected(task, verdict);
    }
    const changedFiles = diff.files.map((file) => file.path);
    return this.#committed(task, await commit(), changedFiles);
  }

  async #rejected(
    task: FixTask,
    verdict: Extract<FixVerdict, { kind: 'rejected' }>,
  ): Promise<FixIssueResult> {
    await this.#ports.workspace.reset(task);
    const reason = untrusted(verdict.reason, this.#options.maxUntrustedTextChars);
    const next = advance(task, eventOf(verdict.event, reason), this.#ports.clock.now());
    const data = { rules: verdict.rules };
    await record(this.#ports, next, { event: 'fix.rejected', level: 'warn', data });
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

function eventOf(
  event: Extract<FixVerdict, { kind: 'rejected' }>['event'],
  reason: string,
): TaskEvent {
  if (event === 'escalate') {
    return { type: 'escalate', reason };
  }
  return event === 'limits_exceeded'
    ? { type: 'limits_exceeded', feedback: reason }
    : { type: 'fix_failed', feedback: reason };
}

function resultOf(task: FixTask, outcome: FixIssueOutcome): FixIssueResult {
  return Object.freeze({
    key: task.key,
    status: task.status,
    outcome,
    commitSha: task.currentAttempt?.commitSha,
    reason: task.lastFeedback,
    changedFiles: task.currentAttempt?.changedFiles ?? [],
    summary: undefined,
  });
}
