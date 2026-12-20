import {
  createSpendBudgetLedger,
  withSpendBudgetLedger,
  type OmegaModelPrice,
  type OmegaSpendAttemptSettlement,
} from '@future-agi/omega-core';

import { nightSpend, SPEND_EVENT } from '../domain/policies/budget.ts';
import type { RunLog } from '../domain/ports/run-log.ts';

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
}

/**
 * Caps each agent run at what is left of MAX_RUN_USD and logs what every model call cost, before its answer
 * is used. A failed call counts with the most it can have cost, since the vendor may have billed it.
 */
export class RunBudget {
  readonly #runLog: RunLog;
  readonly #options: RunBudgetOptions;

  public constructor(runLog: RunLog, options: RunBudgetOptions) {
    this.#runLog = runLog;
    this.#options = options;
  }

  public async run<T>(work: () => Promise<T>, taskKey?: string): Promise<BudgetedRun<T>> {
    const { billableUsd } = nightSpend(await this.#runLog.readAll());
    const left = this.#options.maxRunUsd - billableUsd;
    if (left <= 0) {
      const reason = new Error('MAX_RUN_USD is already spent');
      return { result: { status: 'rejected', reason }, budgetReached: true, modelFailed: false };
    }
    let budgetReached = false;
    let modelFailed = false;
    const ledger = createSpendBudgetLedger({
      policy: {
        maxRunUsd: left,
        reserveOutputTokens: MAX_OUTPUT_TOKENS,
        priceTable: this.#options.prices,
      },
      onSettle: async (settlement) => {
        modelFailed = settlement.outcome !== 'completed';
        await this.#record(settlement, taskKey);
      },
    });
    ledger.subscribe(({ kind }) => {
      budgetReached ||= kind === 'blocked';
    });
    const [result] = await Promise.allSettled([withSpendBudgetLedger(ledger, work)]);
    return { result, budgetReached, modelFailed };
  }

  async #record(settlement: OmegaSpendAttemptSettlement, taskKey?: string): Promise<void> {
    // The provider never got this call, so nothing was spent.
    if (settlement.outcome === 'not_dispatched') {
      return;
    }
    const { id, providerId: model } = settlement.reservation;
    const { outcome, chargedSpend } = settlement;
    const data = { id, usd: chargedSpend.usd, coveredUsd: 0, model, outcome };
    await this.#runLog.append({ level: 'info', event: SPEND_EVENT, taskKey, data });
  }
}
