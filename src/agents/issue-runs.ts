import type { RunOutput } from '@future-agi/omega-core';

import { loadTask } from '../application/task-flow.ts';
import type { EscalateTask } from '../application/use-cases/escalate-task.ts';
import { NOT_PUBLISHED_EVENT, type VerifyFix } from '../application/use-cases/verify-fix.ts';
import { AgentGaveUpError } from '../domain/errors.ts';
import type { FixTask } from '../domain/model/fix-task.ts';
import { isBudgetReached, nightSpend } from '../domain/policies/budget.ts';
import { mayHandBack, nextStepOf } from '../domain/policies/next-step.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { TaskLedger } from '../domain/ports/task-ledger.ts';
import type { AgentEnding, AgentRunner } from './agent-runner.ts';
import type { CrewAgents } from './crew-agents.ts';
import type { DurableRuns, RunStep } from './durable-runs.ts';
import { fixerInput, verifierInput } from './inputs.ts';

export interface IssueRunsParts {
  readonly ledger: TaskLedger;
  readonly runLog: RunLog;
  readonly agents: CrewAgents;
  readonly runner: AgentRunner;
  readonly runs: DurableRuns;
  readonly verifyFix: VerifyFix;
  readonly escalateTask: EscalateTask;
}

export interface IssueRunsOptions {
  readonly maxRunUsd: number;
  readonly maxUntrustedTextChars: number;
}

/** DONE: nothing is left to do. Otherwise the task keeps its status for another shift of this night. */
export type IssueEnding = 'DONE' | 'BUDGET_REACHED' | 'SHIFT_OVER';

/**
 * Takes one issue through its runs: the Fixer, then the Verifier, with at most one handoff back
 * (ARCHITECTURE.md §8). A durable run cannot start another agent, so code links the runs. After each one it
 * reads the ledger: what an agent says decides nothing, and an agent that did not do its step sends the task
 * to a human.
 */
export class IssueRuns {
  readonly #parts: IssueRunsParts;
  readonly #options: IssueRunsOptions;

  public constructor(parts: IssueRunsParts, options: IssueRunsOptions) {
    this.#parts = parts;
    this.#options = options;
  }

  /**
   * Works on the task until it is done, or may not go on. `mayStartAttempt` says whether the shift still
   * takes new work. Throws the error of a step that failed; the caller decides what becomes of the task.
   */
  public async work(key: string, mayStartAttempt: () => boolean): Promise<IssueEnding> {
    let diagnosis: string | undefined;
    for (;;) {
      const task = await this.#load(key);
      const step = diagnosis === undefined ? nextStepOf(task.status) : 'FIX';
      if (step === undefined || (await this.#isVerifiedInDryRun(task))) {
        return 'DONE';
      }
      if (step === 'VERIFY') {
        diagnosis = await this.#verify(task, mayStartAttempt);
      } else {
        const ending = await this.#fix(task, diagnosis, mayStartAttempt);
        if (ending !== undefined) {
          return ending;
        }
        diagnosis = undefined;
      }
    }
  }

  /** Runs one attempt. Returns an ending when the issue cannot go on now. */
  async #fix(
    task: FixTask,
    diagnosis: string | undefined,
    mayStartAttempt: () => boolean,
  ): Promise<IssueEnding | undefined> {
    const isNew = task.status !== 'FIXING';
    if (isNew && !mayStartAttempt()) {
      return this.#stopBefore(task, 'SHIFT_OVER', 'The shift ended before another attempt');
    }
    const attempt = task.attempts.length + (isNew ? 1 : 0);
    const input = fixerInput(task, diagnosis, this.#options.maxUntrustedTextChars);
    const ending = await this.#run({ agent: 'fixer', taskKey: task.key, attempt }, input, false);
    const after = await this.#load(task.key);
    if (after.attempts.length >= attempt && after.status !== 'FIXING') {
      return undefined;
    }
    if (await this.#budgetReached(ending)) {
      return this.#stopBefore(
        after,
        'BUDGET_REACHED',
        'MAX_RUN_USD was reached before another attempt',
      );
    }
    await this.#giveUp(after, ending, 'The Fixer ended without a fix attempt');
    return undefined;
  }

  /** Verifies the fix, or decides about a failed attempt. Returns the diagnosis when it is handed back. */
  async #verify(task: FixTask, mayStartAttempt: () => boolean): Promise<string | undefined> {
    const step: RunStep = { agent: 'verifier', taskKey: task.key, attempt: task.attempts.length };
    const input = verifierInput(task, this.#options.maxUntrustedTextChars);
    const couldHandBack = mayHandBack({ status: 'RETRYABLE', attempts: task.attempts });
    const ending = await this.#run(step, input, couldHandBack && mayStartAttempt());
    let after = await this.#load(task.key);
    const isUntouched = after.status === 'FIXED' || after.status === 'AWAITING_GATE';
    const budgetReached = await this.#budgetReached(ending);
    if (isUntouched && budgetReached) {
      // The fix is paid for, and checking it needs no model.
      await this.#parts.verifyFix.execute({ key: task.key });
      after = await this.#load(task.key);
    } else if (isUntouched && !(await this.#isVerifiedInDryRun(after))) {
      await this.#giveUp(after, ending, 'The Verifier ended without verifying the fix');
      return undefined;
    }
    return after.status === 'RETRYABLE'
      ? this.#decide(after, ending, { mayStart: mayStartAttempt(), budgetReached })
      : undefined;
  }

  /** A RETRYABLE task goes back to the Fixer or to a human, so it never waits for someone to decide. */
  async #decide(
    task: FixTask,
    ending: AgentEnding<RunOutput>,
    { mayStart, budgetReached }: { readonly mayStart: boolean; readonly budgetReached: boolean },
  ): Promise<string | undefined> {
    if (budgetReached) {
      await this.#stopBefore(task, 'DONE', 'MAX_RUN_USD was reached before another attempt');
    } else if (!mayStart) {
      await this.#stopBefore(task, 'DONE', 'The shift ended before another attempt');
    } else {
      const handoff = ending.kind === 'finished' ? ending.value.handoff : undefined;
      if (handoff?.toAgentId === 'fixer' && mayHandBack(task)) {
        return handoff.reason;
      }
      await this.#giveUp(task, ending, 'The Verifier ended without a decision');
    }
    return undefined;
  }

  async #run(
    step: RunStep,
    input: string,
    mayHandBackNow: boolean,
  ): Promise<AgentEnding<RunOutput>> {
    const { agents, runner, runs, runLog } = this.#parts;
    const spec = agents.spec(step.agent, { mayHandBack: mayHandBackNow });
    const work = (): Promise<RunOutput> => runs.run(spec, input, step);
    const ending = await runner.run(step.agent, work, step.taskKey);
    const { agent, attempt, taskKey } = step;
    const data = { agent, attempt, ending: ending.kind };
    await runLog.append({ level: 'info', event: 'agent.ended', taskKey, data });
    if (ending.kind === 'failed' && ending.source === 'tool') {
      throw ending.error;
    }
    return ending;
  }

  /** A task that has failed once goes to a human; one that was never tried can wait in the queue. */
  async #stopBefore(task: FixTask, ending: IssueEnding, why: string): Promise<IssueEnding> {
    if (task.status !== 'RETRYABLE') {
      return ending;
    }
    await this.#escalate(task, why);
    return 'DONE';
  }

  async #giveUp(task: FixTask, ending: AgentEnding<RunOutput>, why: string): Promise<void> {
    if (ending.kind === 'failed' && !(ending.error instanceof AgentGaveUpError)) {
      throw ending.error;
    }
    const content = ending.kind === 'finished' ? ending.value.content : '';
    const answer = typeof content === 'string' ? content.trim() : '';
    await this.#escalate(task, `${why}. Its answer: ${answer === '' ? 'none' : answer}`);
  }

  async #escalate(task: FixTask, why: string): Promise<void> {
    const feedback = task.lastFeedback === undefined ? '' : `\nLast feedback: ${task.lastFeedback}`;
    await this.#parts.escalateTask.execute({ key: task.key, reason: `${why}.${feedback}` });
  }

  async #budgetReached(ending: AgentEnding<RunOutput>): Promise<boolean> {
    if (ending.kind === 'budget_reached') {
      return true;
    }
    const spend = nightSpend(await this.#parts.runLog.readAll());
    return isBudgetReached(spend, this.#options.maxRunUsd);
  }

  /** A dry run leaves a verified fix FIXED, and the log says that its tests passed. */
  async #isVerifiedInDryRun(task: FixTask): Promise<boolean> {
    if (task.status !== 'FIXED') {
      return false;
    }
    const events = await this.#parts.runLog.readAll();
    return events.some(
      ({ event, taskKey, data }) =>
        event === NOT_PUBLISHED_EVENT && taskKey === task.key && data.sha === task.commitSha,
    );
  }

  #load(key: string): Promise<FixTask> {
    return loadTask(this.#parts.ledger, key);
  }
}
