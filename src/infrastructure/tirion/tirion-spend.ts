import type { FixTaskState } from '../../domain/model/fix-task.ts';
import {
  COST_CAP_REACHED_EVENT,
  nightSpend,
  SPEND_EVENT,
  SPEND_UNKNOWN_EVENT,
} from '../../domain/policies/budget.ts';
import {
  FIXER_SPEND_SOURCE,
  isFixerCovered,
  remainingCapUsd,
  unknownCharge,
} from '../../domain/policies/fixer-cost.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { JsonParse } from '../json/parse-json.ts';
import type { ProcessResult } from '../process/process-runner.ts';
import { costOf, mayHaveSpent, stoppedByCostCap, type TirionResult } from './tirion-result.ts';

export interface TirionSpendOptions {
  readonly maxModelRequests: number;
  /** The most one model request can cost: the price of a run that does not say what it cost. */
  readonly maxUsdPerRequest: number;
  readonly maxRunUsd: number;
}

/** What is known about the cost of a run before it starts. */
export interface CostForecast {
  /** A subscription covered the whole of the run before. */
  readonly isCovered: boolean;
  /**
   * What Tirion may spend on the run: what is left of the budget, or the worst case of one run when a
   * subscription is expected to pay, so that a quota which runs out cannot cost more than that.
   */
  readonly capUsd: string;
}

export interface FinishedRun {
  readonly task: FixTaskState;
  /** A name no other run has, for one that never said its session. */
  readonly marker: string;
  readonly run: ProcessResult;
  readonly parse: JsonParse<TirionResult>;
  readonly forecast: CostForecast;
}

/** Keeps what Tirion costs within the night's budget, and in the run log (ARCHITECTURE.md §8.1). */
export class TirionSpend {
  readonly #runLog: RunLog;
  readonly #options: TirionSpendOptions;

  public constructor(runLog: RunLog, options: TirionSpendOptions) {
    this.#runLog = runLog;
    this.#options = options;
  }

  public async forecast(): Promise<CostForecast> {
    const events = await this.#runLog.readAll();
    const isCovered = isFixerCovered(events);
    const { billableUsd } = nightSpend(events);
    const capUsd = isCovered
      ? remainingCapUsd(this.#worstCaseUsd(), 0)
      : remainingCapUsd(this.#options.maxRunUsd, billableUsd);
    return { isCovered, capUsd };
  }

  /** The most one run can cost. */
  #worstCaseUsd(): number {
    return this.#options.maxModelRequests * this.#options.maxUsdPerRequest;
  }

  /**
   * Logs the API-price estimate of the run and the part of it a subscription covers. The session id makes every
   * run count, also two runs of one attempt, and each of them once. What is not known is charged at its worst.
   */
  public async record({ task, marker, run, parse, forecast }: FinishedRun): Promise<void> {
    const taskKey = task.issue.key;
    const session = parse.ok ? parse.value.session_id : undefined;
    const cost = parse.ok ? costOf(parse.value) : undefined;
    const id = `${taskKey}/${String(task.attempts.length)}/${session ?? marker}`;
    const known = typeof session === 'string' ? cost : undefined;
    if (known !== undefined) {
      const { usd, coveredUsd } = known;
      const data = { id, usd, coveredUsd, source: FIXER_SPEND_SOURCE };
      await this.#runLog.append({ level: 'info', event: SPEND_EVENT, taskKey, data });
    }
    if ((known === undefined || known.isPartial) && mayHaveSpent(run, parse)) {
      const charge = unknownCharge(this.#worstCaseUsd(), known, forecast.isCovered);
      const data = { id: `${id}/unknown`, ...charge };
      await this.#runLog.append({ level: 'warn', event: SPEND_UNKNOWN_EVENT, taskKey, data });
    }
    // The cap of a covered run says nothing about what is left of the budget.
    if (!forecast.isCovered && parse.ok && stoppedByCostCap(parse.value)) {
      const data = { maxRunUsd: this.#options.maxRunUsd, capUsd: forecast.capUsd };
      await this.#runLog.append({ level: 'warn', event: COST_CAP_REACHED_EVENT, taskKey, data });
    }
  }
}
