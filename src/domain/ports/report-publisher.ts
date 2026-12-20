import type { NightSummary } from '../model/night-summary.ts';

export interface Report {
  /** The shift date, e.g. `2026-01-01`: one report per night. */
  readonly id: string;
  readonly summary: NightSummary;
  /** The Reporter's wording. Every number in it comes from `summary`. */
  readonly narrative: string;
}

export type PublishOutcome = 'SENT' | 'ALREADY_SENT';

/**
 * Delivers the morning report (adapter: MarkdownReportPublisher; BUILD_PLAN.md Step 7 adds HTML and
 * Discord).
 *
 * - Errors: TransientError on a timeout, HTTP 429 or 5xx; PermanentError when the target rejects
 *   the report (bad webhook, unwritable folder).
 * - Idempotent per `id`: a report already sent is not sent again (ALREADY_SENT).
 * - Timeout: every delivery has the adapter's timeout.
 */
export interface ReportPublisher {
  publish(report: Report): Promise<PublishOutcome>;
}
