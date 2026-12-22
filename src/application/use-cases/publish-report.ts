import type { NightSummary } from '../../domain/model/night-summary.ts';
import type { PublishOutcome, ReportPublisher } from '../../domain/ports/report-publisher.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import {
  REPORT_ALREADY_SENT_EVENT,
  REPORT_PUBLISHED_EVENT,
} from '../../domain/policies/report-record.ts';
import type { BuildReport } from './build-report.ts';

export interface PublishReportPorts {
  readonly runLog: RunLog;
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
 * Sends the morning report (ARCHITECTURE.md §7). Everything but the narrative comes from BuildReport, never
 * from the model. Idempotent per shift date: a report already sent is not sent again.
 */
export class PublishReport {
  readonly #ports: PublishReportPorts;
  readonly #report: BuildReport;

  public constructor(ports: PublishReportPorts, report: BuildReport) {
    this.#ports = ports;
    this.#report = report;
  }

  public async execute(input: PublishReportInput): Promise<PublishReportResult> {
    const { shiftDate: id, narrative } = input;
    const report = await this.#report.execute({ id, narrative });
    const outcome = await this.#ports.publisher.publish(report);
    const event = outcome === 'SENT' ? REPORT_PUBLISHED_EVENT : REPORT_ALREADY_SENT_EVENT;
    // With its words and its crew, which nothing else records: `rebuild` reads them again.
    const data = { id, narrative, crew: report.crew };
    await this.#ports.runLog.append({ level: 'info', event, data });
    return Object.freeze({ outcome, summary: report.summary });
  }
}
