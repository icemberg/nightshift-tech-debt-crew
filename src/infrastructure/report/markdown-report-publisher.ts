import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../domain/ports/report-publisher.ts';
import type { SecretRedactor } from '../logging/secret-redactor.ts';
import { writeFileAtomically } from '../persistence/atomic-file.ts';
import { systemErrorCode } from '../system-error.ts';
import { markdownReport } from './markdown-report.ts';

export interface MarkdownReportPublisherOptions {
  /** The folder of the night. */
  readonly folder: string;
  readonly redactor: SecretRedactor;
  /** One line per agent: the model and the prompt version that ran. */
  readonly crew: readonly string[];
}

/**
 * Writes the morning report as `morning-report.md`. A report that says the same is not written again; a
 * changed one, after a second shift in the same night, replaces the old file. Throws PermanentError
 * REPORT_WRITE_FAILED when the file cannot be read or written.
 */
export class MarkdownReportPublisher implements ReportPublisher {
  readonly #clock: Clock;
  readonly #options: MarkdownReportPublisherOptions;

  public constructor(clock: Clock, options: MarkdownReportPublisherOptions) {
    this.#clock = clock;
    this.#options = options;
  }

  public async publish(report: Report): Promise<PublishOutcome> {
    const { folder, redactor, crew } = this.#options;
    const path = join(folder, 'morning-report.md');
    const text = redactor.redact(markdownReport(redactedTexts(report, redactor), crew));
    try {
      if ((await textOf(path)) === text) {
        return 'ALREADY_SENT';
      }
      await writeFileAtomically(path, text, this.#clock);
      return 'SENT';
    } catch (cause) {
      throw new PermanentError('REPORT_WRITE_FAILED', `The report ${path} cannot be written`, {
        cause,
        context: { path },
      });
    }
  }
}

/** The outside texts are redacted before they are escaped: an escape inside a secret would hide it. */
function redactedTexts(report: Report, redactor: SecretRedactor): Report {
  const needsHuman = report.summary.needsHuman.map((entry) => ({
    ...entry,
    message: redactor.redact(entry.message),
    component: redactor.redact(entry.component),
    reason: entry.reason === undefined ? undefined : redactor.redact(entry.reason),
  }));
  const ready = report.summary.ready.map((entry) => ({
    ...entry,
    title: redactor.redact(entry.title),
  }));
  return {
    ...report,
    summary: { ...report.summary, needsHuman, ready },
    narrative: redactor.redact(report.narrative),
  };
}

async function textOf(path: string): Promise<string | undefined> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    return await readFile(path, 'utf8');
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}
