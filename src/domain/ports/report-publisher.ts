import type { CarefulReviews, NightSummary } from '../model/night-summary.ts';
import type { NightTimeline } from '../policies/night-timeline.ts';
import type { NightTroubles } from '../policies/night-troubles.ts';

/** Everything a morning report says, the same for every place it goes to. Code builds all but the narrative. */
export interface Report {
  /** The shift date, e.g. `2026-01-01`: one report per night. */
  readonly id: string;
  readonly summary: NightSummary;
  readonly troubles: NightTroubles;
  /** Undefined when no shift ran. */
  readonly timeline: NightTimeline | undefined;
  readonly reviews: CarefulReviews;
  /** The Reporter's wording. Undefined when the log of an earlier night does not hold it. */
  readonly narrative: string | undefined;
  /** One line per agent: the model and the prompt version that ran. */
  readonly crew: readonly string[];
  /** Built from the log and the ledger of an earlier night, not by its shift. */
  readonly isBuiltAfterwards: boolean;
}

/** NOT_SENT: a place the night does not depend on failed. The publisher has logged why. */
export type PublishOutcome = 'SENT' | 'ALREADY_SENT' | 'NOT_SENT';

/**
 * Delivers the morning report (adapters: MarkdownReportPublisher, HtmlReportPublisher, DiscordReportPublisher).
 *
 * - Errors: PermanentError when a file cannot be written. A failure of Discord is an outcome, NOT_SENT.
 * - Idempotent per `id`: a report already sent is not sent again (ALREADY_SENT).
 * - Timeout: every delivery has the adapter's timeout.
 */
export interface ReportPublisher {
  publish(report: Report): Promise<PublishOutcome>;
}
