import { AttemptCommitMismatchError, PermanentError } from '../../domain/errors.ts';
import type { FixTask } from '../../domain/model/fix-task.ts';
import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import type { TaskStatus } from '../../domain/model/task-status.ts';
import {
  isSameCommit,
  type GateCondition,
  type GateResult,
} from '../../domain/policies/gate-result.ts';
import { mayMerge } from '../../domain/policies/merge-policy.ts';
import type { NoGamingViolation } from '../../domain/policies/no-gaming-policy.ts';
import type { TaskEvent } from '../../domain/policies/task-state-machine.ts';
import type { PullRequestDraft, PullRequestHost } from '../../domain/ports/pull-request-host.ts';
import type { QualityGate } from '../../domain/ports/quality-gate.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { TestResult } from '../../domain/ports/test-runner.ts';
import type { AttemptCommit, Workspace } from '../../domain/ports/workspace.ts';
import { retryTransient, type RetryContext } from '../retry.ts';
import { fewerTestsThanBase, type TestCountPorts } from '../test-counts.ts';
import { advance, fixTitle, loadTask, record, untrusted } from '../task-flow.ts';

/** Logged by a dry run once the tests have passed, with the commit it would have pushed. */
export const NOT_PUBLISHED_EVENT = 'verify.not_published';

/** How often the gate is asked while it is PENDING. */
export const GATE_POLL_INTERVAL_MS = 30_000;

// Merge refusals that need a person; any other merge error is thrown on.
const MERGE_REFUSALS: ReadonlySet<string> = new Set([
  'MERGE_CONFLICT',
  'MERGE_BLOCKED',
  'HEAD_MOVED',
  'PR_CLOSED',
]);

// A path comes from SonarQube, so only a plain one, with no space or markdown, goes in public text.
const PLAIN_PATH = /^[\w./$+-]+$/;

export interface VerifyFixPorts extends RetryContext, TestCountPorts {
  readonly ledger: TaskLedger;
  readonly workspace: Workspace;
  readonly pullRequests: PullRequestHost;
  readonly gate: QualityGate;
}

export interface VerifyFixOptions {
  readonly defaultBranch: string;
  readonly gateTimeoutMinutes: number;
  readonly autoMerge: boolean;
  /** Stop after the tests: no push, no pull request and no merge. The task stays FIXED. */
  readonly dryRun: boolean;
  readonly maxUntrustedTextChars: number;
}

export interface VerifyFixResult {
  readonly key: string;
  readonly status: TaskStatus;
  readonly pullRequestUrl: string | undefined;
  readonly reason: string | undefined;
}

/**
 * Verifies a committed fix (ARCHITECTURE.md §7): runs the tests of the recorded commit, and hands the task to
 * a person when fewer of them ran than on its base commit. Then it pushes the commit, opens
 * (or reuses) its pull request, and waits for the quality gate of that exact commit until
 * GATE_TIMEOUT_MINUTES. Merges only when mayMerge allows it. A dry run stops after the tests. Idempotent:
 * every step checks what the ledger already records, and the push and the pull request are no-ops when
 * already done.
 */
export class VerifyFix {
  readonly #ports: VerifyFixPorts;
  readonly #options: VerifyFixOptions;

  public constructor(ports: VerifyFixPorts, options: VerifyFixOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(input: { readonly key: string }): Promise<VerifyFixResult> {
    let task = await loadTask(this.#ports.ledger, input.key);
    if (task.status === 'FIXED') {
      task = await this.#testAndOpen(task);
    }
    if (task.status === 'AWAITING_GATE' && !this.#options.dryRun) {
      task = await this.#awaitGate(task);
    }
    if (task.status === 'READY' && !this.#options.dryRun) {
      task = await this.#mergeIfAllowed(task);
    }
    const { key, status, pullRequestUrl, lastFeedback } = task;
    return Object.freeze({ key, status, pullRequestUrl, reason: lastFeedback });
  }

  async #testAndOpen(task: FixTask): Promise<FixTask> {
    const { workspace, testRunner } = this.#ports;
    await this.#retry('workspace.prepareBranch', task, () => workspace.prepareBranch(task));
    const commit = requireCommit(task, await workspace.attemptCommit(task));
    const tests = await testRunner.run(commit.sha);
    if (tests.status !== 'PASSED') {
      return this.#testsFailed(task, tests);
    }
    const run = { taskKey: task.key, base: commit.parent, counts: tests.counts };
    const fewer = await fewerTestsThanBase(this.#ports, run);
    if (fewer.length > 0) {
      return this.#testsWeakened(task, fewer);
    }
    await this.#log(task, 'verify.tests_passed', { ...tests.counts });
    if (this.#options.dryRun) {
      await this.#log(task, NOT_PUBLISHED_EVENT, { sha: task.commitSha });
      return task;
    }
    return this.#publish(task);
  }

  async #publish(task: FixTask): Promise<FixTask> {
    const { workspace } = this.#ports;
    const published = await this.#retry('workspace.publish', task, () => workspace.publish(task));
    assertCommit(task, published.sha);
    const draft = this.#draft(task);
    const pr = await this.#retry('pullRequests.findOrOpen', task, () =>
      this.#ports.pullRequests.findOrOpen(draft),
    );
    const event: TaskEvent = {
      type: 'pr_opened',
      pullRequestUrl: pr.url,
      pullRequestNumber: pr.number,
    };
    const next = task.transition(event, this.#ports.clock.now());
    const data = { pr: pr.number, sha: task.commitSha, pushed: published.pushed };
    await record(this.#ports, next, { event: 'verify.pr_opened', data });
    return next;
  }

  async #testsFailed(task: FixTask, tests: TestResult): Promise<FixTask> {
    const text = `The tests ended ${tests.status}:\n${tests.output}`;
    const feedback = untrusted(text, this.#options.maxUntrustedTextChars);
    const next = advance(task, { type: 'tests_failed', feedback }, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'verify.tests_failed', level: 'warn' });
    return next;
  }

  /** Tests kept from running are a test made weaker, which a person looks at (NoGamingPolicy). */
  async #testsWeakened(task: FixTask, violations: readonly NoGamingViolation[]): Promise<FixTask> {
    const details = violations.map((violation) => violation.detail).join('; ');
    const reason = `NoGamingPolicy: ${details}`;
    const next = task.transition({ type: 'escalate', reason }, this.#ports.clock.now());
    const rules = violations.map((violation) => violation.rule);
    await record(this.#ports, next, {
      event: 'verify.tests_weakened',
      level: 'warn',
      data: { rules },
    });
    return next;
  }

  async #awaitGate(task: FixTask): Promise<FixTask> {
    const gate = await this.#pollGate(task);
    const now = this.#ports.clock.now();
    const data = { pr: task.pullRequest, sha: task.commitSha, gate: gate.status };
    const level = gate.status === 'PASSED' ? 'info' : 'warn';
    const next = advance(task, this.#gateEvent(task, gate), now);
    await record(this.#ports, next, { event: 'verify.gate', level, data });
    return next;
  }

  /** Polls the gate for the task's commit until it is not PENDING or the deadline has passed. */
  async #pollGate(task: FixTask): Promise<GateResult> {
    const query = { pr: task.pullRequest, sha: task.commitSha };
    // The deadline counts from when the task entered AWAITING_GATE; polling never saves the task,
    // so a restart keeps the same deadline.
    const deadline = Date.parse(task.updatedAt) + this.#options.gateTimeoutMinutes * 60_000;
    for (;;) {
      const result = await this.#retry('gate.status', task, () => this.#ports.gate.status(query));
      const left = deadline - this.#ports.clock.now().getTime();
      if (result.status !== 'PENDING' || left <= 0) {
        return result;
      }
      await this.#ports.clock.wait(Math.min(GATE_POLL_INTERVAL_MS, left));
    }
  }

  #gateEvent(task: FixTask, gate: GateResult): TaskEvent {
    if (gate.status === 'PASSED') {
      return { type: 'gate_passed' };
    }
    if (gate.status === 'FAILED') {
      const text = `The quality gate FAILED: ${describeConditions(gate.failedConditions)}`;
      return {
        type: 'gate_failed',
        feedback: untrusted(text, this.#options.maxUntrustedTextChars),
      };
    }
    const minutes = String(this.#options.gateTimeoutMinutes);
    const reason = `The quality gate was still PENDING after ${minutes} minutes: ${task.pullRequestUrl ?? ''}`;
    return { type: 'gate_timed_out', reason };
  }

  async #mergeIfAllowed(task: FixTask): Promise<FixTask> {
    if (!this.#options.autoMerge) {
      return task;
    }
    const query = { pr: task.pullRequest, sha: task.commitSha };
    const gate = await this.#retry('gate.status', task, () => this.#ports.gate.status(query));
    // READY is reached only through pr_opened, which is recorded only after the tests passed.
    const facts = { gate: gate.status, testsPassed: true, autoMerge: this.#options.autoMerge };
    if (!mayMerge(facts)) {
      await this.#log(task, 'verify.merge_refused', { gate: gate.status }, 'warn');
      return task;
    }
    try {
      await this.#retry('pullRequests.merge', task, () =>
        this.#ports.pullRequests.merge(query.pr, query.sha),
      );
    } catch (error) {
      return this.#mergeFailed(task, error);
    }
    const next = task.transition({ type: 'merged' }, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'verify.merged', data: { pr: query.pr } });
    return next;
  }

  async #mergeFailed(task: FixTask, error: unknown): Promise<FixTask> {
    if (!(error instanceof PermanentError) || !MERGE_REFUSALS.has(error.code)) {
      throw error;
    }
    const reason = `The merge was refused (${error.code}): ${task.pullRequestUrl ?? ''}`;
    const next = task.transition({ type: 'escalate', reason }, this.#ports.clock.now());
    await record(this.#ports, next, { event: 'verify.merge_failed', level: 'warn' });
    return next;
  }

  #draft(task: FixTask): PullRequestDraft {
    const body = [
      `Fixes SonarQube issue ${task.key} (rule ${task.issue.rule})${placeOf(task.issue)}.`,
      '',
      'Opened by the Night Shift crew after the tests passed. The SonarQube quality gate on this',
      'commit decides whether it is ready.',
    ].join('\n');
    return { branch: task.branch, base: this.#options.defaultBranch, title: fixTitle(task), body };
  }

  #retry<T>(name: string, task: FixTask, work: () => Promise<T>): Promise<T> {
    return retryTransient(this.#ports, { name, taskKey: task.key }, work);
  }

  async #log(
    task: FixTask,
    event: string,
    data: Readonly<Record<string, unknown>>,
    level: 'info' | 'warn' = 'info',
  ): Promise<void> {
    await this.#ports.runLog.append({ level, event, taskKey: task.key, data });
  }
}

/** @throws AttemptCommitMismatchError when the branch does not hold the commit the task recorded. */
function requireCommit(task: FixTask, found: AttemptCommit | undefined): AttemptCommit {
  if (found === undefined || !isSameCommit(found.sha, task.commitSha)) {
    throw new AttemptCommitMismatchError(task.key, task.commitSha, found?.sha);
  }
  return found;
}

/** @throws AttemptCommitMismatchError when `found` is not the commit the task recorded. */
function assertCommit(task: FixTask, found: string | undefined): void {
  if (found === undefined || !isSameCommit(found, task.commitSha)) {
    throw new AttemptCommitMismatchError(task.key, task.commitSha, found);
  }
}

/** Where the issue is, for the pull request: as much of it as is known and plain. */
function placeOf(issue: SonarIssue): string {
  if (!PLAIN_PATH.test(issue.component)) {
    return '';
  }
  const line = issue.line === undefined ? '' : `, line ${String(issue.line)}`;
  return ` in \`${issue.component}\`${line}`;
}

function describeConditions(conditions: readonly GateCondition[]): string {
  return conditions
    .map((c) => `${c.metric} was ${c.actual ?? '?'} (threshold ${c.threshold ?? '?'})`)
    .join('; ');
}
