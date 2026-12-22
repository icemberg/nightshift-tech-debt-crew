import { summarizeNight, type NightSummary } from '../../domain/model/night-summary.ts';
import { nightSpend, recoveredCrashes } from '../../domain/policies/budget.ts';
import { nightTimes } from '../../domain/policies/night-times.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';

export interface BuildNightSummaryPorts {
  readonly ledger: TaskLedger;
  readonly runLog: RunLog;
}

/**
 * Folds the ledger and the run log into the night's numbers (ARCHITECTURE.md §7). Pure apart from
 * reading: running it twice gives the same summary. The counts come from the ledger only.
 */
export class BuildNightSummary {
  readonly #ports: BuildNightSummaryPorts;

  public constructor(ports: BuildNightSummaryPorts) {
    this.#ports = ports;
  }

  public async execute(): Promise<NightSummary> {
    const tasks = await this.#ports.ledger.all();
    const events = await this.#ports.runLog.readAll();
    return summarizeNight(tasks, {
      recoveredCrashes: recoveredCrashes(events),
      spend: nightSpend(events),
      times: nightTimes(events),
    });
  }
}
