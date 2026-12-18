import type { NightSummary } from '../../domain/model/night-summary.ts';
import type { PublishOutcome, ReportPublisher } from '../../domain/ports/report-publisher.ts';
import { retryTransient, type RetryContext } from '../retry.ts';
import type { BuildNightSummary } from './build-night-summary.ts';

export interface PublishReportPorts extends RetryContext {
  readonly publisher: ReportPublisher;
}

export interface PublishReportInput {
  /** The shift date, e.g. `2026-01-01`: the report's id, so a night is reported once. */
  readonly shiftDate: string;
  /** The Reporter's wording. Its numbers are never used: the summary comes from the ledger. */
  readonly narrative: string;
}

export interface PublishReportResult {
  readonly outcome: PublishOutcome;
  readonly summary: NightSummary;
}

/**
 * Sends the morning report (ARCHITECTURE.md §7). The numbers come from BuildNightSummary, never
 * from the model. Idempotent per shift date: a report already sent is not sent again.
 */
export class PublishReport {
  readonly #ports: PublishReportPorts;
  readonly #summary: BuildNightSummary;

  public constructor(ports: PublishReportPorts, summary: BuildNightSummary) {
    this.#ports = ports;
    this.#summary = summary;
  }

  public async execute(input: PublishReportInput): Promise<PublishReportResult> {
    const summary = await this.#summary.execute();
    const report = { id: input.shiftDate, summary, narrative: input.narrative };
    const step = { name: 'report.publish' };
    const outcome = await retryTransient(this.#ports, step, () =>
      this.#ports.publisher.publish(report),
    );
    const event = outcome === 'SENT' ? 'report.published' : 'report.already_sent';
    await this.#ports.runLog.append({ level: 'info', event, data: { id: input.shiftDate } });
    return Object.freeze({ outcome, summary });
  }
}
