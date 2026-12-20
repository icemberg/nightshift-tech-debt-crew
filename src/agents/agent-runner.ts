import { AgentGaveUpError, PermanentError } from '../domain/errors.ts';
import type { RunBudget } from './run-budget.ts';
import type { ToolErrors } from './tools/tool-errors.ts';

/** How an agent run ended. Only code that reads the ledger can tell whether the agent did its step. */
export type AgentEnding<T> =
  | { readonly kind: 'finished'; readonly value: T }
  | { readonly kind: 'budget_reached' }
  | { readonly kind: 'failed'; readonly error: unknown };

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
    const { result, budgetReached, modelFailed } = await this.#budget.run(work, taskKey);
    const toolError = this.#toolErrors.take();
    if (toolError !== undefined) {
      return { kind: 'failed', error: toolError };
    }
    if (result.status === 'fulfilled') {
      return { kind: 'finished', value: result.value };
    }
    if (budgetReached) {
      return { kind: 'budget_reached' };
    }
    const cause: unknown = result.reason;
    const error = modelFailed
      ? new PermanentError('MODEL_FAILED', `The model of the ${agent} failed`, { cause })
      : new AgentGaveUpError(agent, cause);
    return { kind: 'failed', error };
  }
}
