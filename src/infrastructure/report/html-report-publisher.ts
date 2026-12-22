import { join } from 'node:path';

import type { SonarProject } from '../../domain/policies/pull-request-text.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../domain/ports/report-publisher.ts';
import type { SecretRedactor } from '../logging/secret-redactor.ts';
import { htmlReport } from './html-report.ts';
import { localTimes } from './local-time.ts';
import { redactedReport } from './redacted-report.ts';
import { writeReportFile } from './report-file.ts';

export const HTML_REPORT_FILE = 'morning-report.html';

export interface HtmlReportPublisherOptions {
  /** The folder of the night. */
  readonly folder: string;
  readonly redactor: SecretRedactor;
  /** The time zone of the person who reads it, such as `Asia/Kolkata`. */
  readonly timeZone: string;
  readonly project: SonarProject;
}

/** Writes the morning report as one self-contained page, `morning-report.html`. Errors: see writeReportFile. */
export class HtmlReportPublisher implements ReportPublisher {
  readonly #clock: Clock;
  readonly #options: HtmlReportPublisherOptions;

  public constructor(clock: Clock, options: HtmlReportPublisherOptions) {
    this.#clock = clock;
    this.#options = options;
  }

  public publish(report: Report): Promise<PublishOutcome> {
    const { folder, redactor, timeZone, project } = this.#options;
    const page = htmlReport(redactedReport(report, redactor), {
      times: localTimes(timeZone),
      project,
    });
    return writeReportFile(join(folder, HTML_REPORT_FILE), redactor.redact(page), this.#clock);
  }
}
