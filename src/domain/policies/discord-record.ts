import type { RunEvent } from '../ports/run-log.ts';

// What the log says about the one Discord message of a night. All names begin with `report.`, so none of it counts
// as a part of the night itself.

/** Logged before the call, so that a crash in the middle cannot lead to a second message. */
export const DISCORD_SENDING_EVENT = 'report.discord_sending';
export const DISCORD_SENT_EVENT = 'report.discord_sent';
/** `data: { code, mayHaveArrived }`. */
export const DISCORD_FAILED_EVENT = 'report.discord_failed';
/** A rate limit of Discord: `data: { service, waitMs }`. The night is over, so it is no wait of the shift. */
export const DISCORD_WAITING_EVENT = 'report.discord_waiting';

/** UNKNOWN: it may have arrived. FAILED: it surely has not, so it may be sent again. */
export type DiscordState = 'NONE' | 'SENT' | 'UNKNOWN' | 'FAILED';

const RECORDS: ReadonlySet<string> = new Set([
  DISCORD_SENDING_EVENT,
  DISCORD_SENT_EVENT,
  DISCORD_FAILED_EVENT,
]);

/** When in doubt, the message counts as sent: none is better than two. */
export function discordState(events: readonly RunEvent[]): DiscordState {
  const last = events.findLast(({ event }) => RECORDS.has(event));
  if (last === undefined) {
    return 'NONE';
  }
  if (last.event === DISCORD_SENT_EVENT) {
    return 'SENT';
  }
  const isFailed = last.event === DISCORD_FAILED_EVENT && last.data.mayHaveArrived === false;
  return isFailed ? 'FAILED' : 'UNKNOWN';
}
