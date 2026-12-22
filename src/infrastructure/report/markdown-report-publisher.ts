import { join } from 'node:path';

import type { Clock } from '../../domain/ports/clock.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../domain/ports/report-publisher.ts';
import type { SecretRedactor } from '../logging/secret-redactor.ts';
import { markdownReport } from './markdown-report.ts';
import { redactedReport } from './redacted-report.ts';
import { writeReportFile } from './report-file.ts';

export interface MarkdownReportPublisherOptions {
  /** The folder of the night. */
  readonly folder: string;
  readonly redactor: SecretRedactor;
}

/** Writes the morning report as `morning-report.md`. Errors: see writeReportFile. */
export class MarkdownReportPublisher implements ReportPublisher {
  readonly #clock: Clock;
  readonly #options: MarkdownReportPublisherOptions;

  public constructor(clock: Clock, options: MarkdownReportPublisherOptions) {
    this.#clock = clock;
    this.#options = options;
  }

  public publish(report: Report): Promise<PublishOutcome> {
    const { folder, redactor } = this.#options;
    const text = redactor.redact(markdownReport(redactedReport(report, redactor)));
    return writeReportFile(join(folder, 'morning-report.md'), text, this.#clock);
  }
}
