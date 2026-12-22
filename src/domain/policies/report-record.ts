import type { RunEvent } from '../ports/run-log.ts';
import { SPEND_EVENT } from './budget.ts';

/** Logged when a report was published: `data: { id, narrative, crew }`, so it can be built again later. */
export const REPORT_PUBLISHED_EVENT = 'report.published';
/** Logged when the report already said the same. */
export const REPORT_ALREADY_SENT_EVENT = 'report.already_sent';

/** What only the report of that night knew: neither the ledger nor the other events hold it. */
export interface ReportRecord {
  /** The words of the Reporter. Nights before 2026-12-22 did not log them. */
  readonly narrative: string | undefined;
  /** One line per agent, or the models that the log names. */
  readonly crew: readonly string[];
}

export function reportRecord(events: readonly RunEvent[]): ReportRecord {
  const { narrative, crew } =
    events.findLast(({ event }) => event === REPORT_PUBLISHED_EVENT)?.data ?? {};
  return Object.freeze({
    narrative: typeof narrative === 'string' ? narrative : undefined,
    crew: Array.isArray(crew)
      ? crew.filter((line) => typeof line === 'string')
      : crewFromSpend(events),
  });
}

function crewFromSpend(events: readonly RunEvent[]): readonly string[] {
  const models = events
    .filter(({ event }) => event === SPEND_EVENT)
    .map(({ data }) => data.model)
    .filter((model) => typeof model === 'string');
  return models.length === 0 ? [] : [`agents: ${[...new Set(models)].join(', ')}`, 'fixes: Tirion'];
}
