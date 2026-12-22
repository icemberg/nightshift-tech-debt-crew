import { describe, expect, it } from 'vitest';

import { discordState } from '../../../src/domain/policies/discord-record.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

function event(name: string, data: RunEvent['data'] = {}): RunEvent {
  return { ts: '2026-01-01T22:00:00.000Z', level: 'info', event: name, data };
}

const SENDING = event('report.discord_sending');
const refused = (mayHaveArrived: unknown): RunEvent =>
  event('report.discord_failed', { code: 'HTTP_404', mayHaveArrived });

describe('discordState', () => {
  it.each<[string, readonly RunEvent[], string]>([
    ['a night without a try', [event('report.published')], 'NONE'],
    ['a message that arrived', [SENDING, event('report.discord_sent')], 'SENT'],
    ['a crash in the middle of sending', [SENDING, event('shift.resumed')], 'UNKNOWN'],
    ['a message that was refused', [SENDING, refused(false)], 'FAILED'],
    ['a failure after which nobody can say', [SENDING, refused(true)], 'UNKNOWN'],
    ['a failure the log says too little about', [SENDING, refused(undefined)], 'UNKNOWN'],
    [
      'a refused one that arrived later',
      [SENDING, refused(false), SENDING, event('report.discord_sent')],
      'SENT',
    ],
  ])('knows %s', (_what, events, expected) => {
    expect(discordState(events)).toBe(expected);
  });
});
