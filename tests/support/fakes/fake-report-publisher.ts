import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../../src/domain/ports/report-publisher.ts';
import { settle } from './settle.ts';

/** Records each report it delivers; a report id it has already delivered is not sent again. */
export class FakeReportPublisher implements ReportPublisher {
  private readonly sent = new Map<string, Report>();

  public publish(report: Report): Promise<PublishOutcome> {
    return settle((): PublishOutcome => {
      if (this.sent.has(report.id)) {
        return 'ALREADY_SENT';
      }
      this.sent.set(report.id, report);
      return 'SENT';
    });
  }

  /** Every report actually delivered, in order. */
  public reports(): readonly Report[] {
    return [...this.sent.values()];
  }
}
