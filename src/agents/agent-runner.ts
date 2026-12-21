import { AgentGaveUpError, PermanentError } from '../domain/errors.ts';
import { stopOf } from './model-calls.ts';
import type { BudgetedRun, RunBudget } from './run-budget.ts';
import type { ToolErrors } from './tools/tool-errors.ts';

/** How an agent run ended. Only code that reads the ledger can tell whether the agent did its step. */
export type AgentEnding<T> =
  | { readonly kind: 'finished'; readonly value: T }
  | { readonly kind: 'budget_reached' }
  /** The vendor of its model takes no more calls tonight: no money, or a limit that outlasts the shift. */
  | { readonly kind: 'blocked' }
  /** `tool`: a use case failed, so its step is in doubt. `agent`: the model or the agent itself did. */
  | { readonly kind: 'failed'; readonly source: 'tool' | 'agent'; readonly error: unknown };

/** Runs an agent once, with this input. Its tools have done their work when it ends. */
export type AgentCall = (input: string) => Promise<AgentEnding<unknown>>;

/**
 * Runs one agent under the budget and says how it ended, with the real error: a failed use case first, then
 * a failed provider (an infrastructure failure), then an agent that never came to an end.
 */
export class AgentRunner {
  readonly #budget: RunBudget;
  readonly #toolErrors: ToolErrors;

  public constructor(budget: RunBudget, toolErrors: ToolErrors) {
    this.#budget = budget;
    this.#toolErrors = toolErrors;
  }

  public async run<T>(
    agent: string,
    work: () => Promise<T>,
    taskKey?: string,
  ): Promise<AgentEnding<T>> {
    this.#toolErrors.take();
    const { result, ...calls } = await this.#budget.run(work, taskKey);
    const toolError = this.#toolErrors.take();
    if (toolError !== undefined) {
      return { kind: 'failed', source: 'tool', error: toolError };
    }
    return result.status === 'fulfilled'
      ? { kind: 'finished', value: result.value }
      : endingWithoutAnswer(agent, calls, result.reason);
  }
}

function endingWithoutAnswer(
  agent: string,
  { budgetReached, modelFailed, modelError }: Omit<BudgetedRun<unknown>, 'result'>,
  cause: unknown,
): AgentEnding<never> {
  if (budgetReached) {
    return { kind: 'budget_reached' };
  }
  if (modelError !== undefined) {
    return stopOf(modelError) === undefined
      ? { kind: 'failed', source: 'agent', error: modelError }
      : { kind: 'blocked' };
  }
  const error = modelFailed
    ? new PermanentError('MODEL_FAILED', `The model of the ${agent} failed`, { cause })
    : new AgentGaveUpError(agent, cause);
  return { kind: 'failed', source: 'agent', error };
}
