import {
  createSpendBudgetLedger,
  withSpendBudgetLedger,
  type OmegaModelPrice,
  type OmegaSpendAttemptSettlement,
  type OmegaSpendBudgetPolicy,
} from '@future-agi/omega-core';

import type { InfrastructureError } from '../domain/errors.ts';
import { nightSpend, SPEND_EVENT } from '../domain/policies/budget.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { CallReport, ModelCalls } from './model-calls.ts';

/**
 * Most output tokens of one model call. Omega's own default under a budget is 1,024 for most models, which
 * a model that thinks first can use up before it answers. Anthropic models keep Omega's 4,096.
 */
const MAX_OUTPUT_TOKENS = 8_192;

export interface RunBudgetOptions {
  readonly maxRunUsd: number;
  /** The price of every model in use, by its vendor:model id. */
  readonly prices: Readonly<Record<string, OmegaModelPrice>>;
}

/** How the model calls of one run went, apart from what the run says itself. */
export interface BudgetedRun<T> {
  readonly result: PromiseSettledResult<T>;
  /** True when a call was refused because too little of MAX_RUN_USD is left. */
  readonly budgetReached: boolean;
  /** True when the last call failed at the provider. */
  readonly modelFailed: boolean;
  /** The typed error of that call, when its vendor gives one. */
  readonly modelError: InfrastructureError | undefined;
}

/**
 * Caps each agent run at what is left of MAX_RUN_USD and logs what every model call cost, before its answer
 * is used. A failed call counts with the most it can have cost, since the vendor may have billed it. Only a
 * vendor that reports its calls (ModelCalls) can say that it did not.
 */
export class RunBudget {
  readonly #runLog: RunLog;
  readonly #calls: ModelCalls;
  readonly #options: RunBudgetOptions;

  public constructor(runLog: RunLog, calls: ModelCalls, options: RunBudgetOptions) {
    this.#runLog = runLog;
    this.#calls = calls;
    this.#options = options;
  }

  public async run<T>(work: () => Promise<T>, taskKey?: string): Promise<BudgetedRun<T>> {
    const { billableUsd } = nightSpend(await this.#runLog.readAll());
    const left = this.#options.maxRunUsd - billableUsd;
    if (left <= 0) {
      const reason = new Error('MAX_RUN_USD is already spent');
      const result = { status: 'rejected', reason } as const;
      return { result, budgetReached: true, modelFailed: false, modelError: undefined };
    }
    this.#calls.begin(taskKey);
    let budgetReached = false;
    let modelFailed = false;
    let modelError: InfrastructureError | undefined;
    const ledger = createSpendBudgetLedger({
      policy: this.#policy(left),
      onSettle: async (settlement) => {
        const report = this.#calls.take();
        modelFailed = settlement.outcome !== 'completed';
        modelError = report?.error;
        await this.#record(settlement, report, taskKey);
      },
    });
    ledger.subscribe(({ kind }) => {
      budgetReached ||= kind === 'blocked';
    });
    const [result] = await Promise.allSettled([withSpendBudgetLedger(ledger, work)]);
    return { result, budgetReached, modelFailed, modelError };
  }

  #policy(maxRunUsd: number): OmegaSpendBudgetPolicy {
    const { prices: priceTable } = this.#options;
    return { maxRunUsd, reserveOutputTokens: MAX_OUTPUT_TOKENS, priceTable };
  }

  async #record(
    { reservation, outcome, chargedSpend }: OmegaSpendAttemptSettlement,
    report: CallReport | undefined,
    taskKey?: string,
  ): Promise<void> {
    const { id, providerId: model, reservedSpend } = reservation;
    for (let n = 1; n <= (report?.unansweredTries ?? 0); n += 1) {
      const tryId = `${id}/unanswered-${String(n)}`;
      await this.#log({ id: tryId, usd: reservedSpend.usd, model, outcome: 'unanswered' }, taskKey);
    }
    // The provider never got this call, or does not charge for it, so nothing more was spent.
    if (outcome === 'not_dispatched' || report?.served === false) {
      return;
    }
    const inr = report?.costInr === undefined ? {} : { costInr: report.costInr };
    await this.#log({ id, usd: chargedSpend.usd, model, outcome, ...inr }, taskKey);
  }

  /** No subscription covers a model call. */
  async #log(call: Readonly<Record<string, unknown>>, taskKey?: string): Promise<void> {
    const data = { ...call, coveredUsd: 0 };
    await this.#runLog.append({ level: 'info', event: SPEND_EVENT, taskKey, data });
  }
}
