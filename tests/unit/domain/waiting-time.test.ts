import { describe, expect, it } from 'vitest';

import { waitedMsSince, waitsIn } from '../../../src/domain/policies/waiting-time.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';
import { NOW } from '../../support/domain.ts';

const MINUTE = 60_000;
const at = (minute: number): Date => new Date(NOW.getTime() + minute * MINUTE);

function event(minute: number, name: string, data: RunEvent['data'] = {}): RunEvent {
  return { ts: at(minute).toISOString(), level: 'warn', event: name, data };
}

describe('waitedMsSince', () => {
  it.each<[string, readonly RunEvent[], number]>([
    ['nothing', [event(1, 'verify.gate')], 0],
    ['an outage that ended', [event(2, 'shift.waiting'), event(7, 'shift.continued')], 5],
    [
      'one that lasted past the shift',
      [event(2, 'shift.waiting'), event(9, 'shift.waiting_ended')],
      7,
    ],
    ['one that still lasts', [event(12, 'shift.waiting')], 8],
    ['one cut short by a crash', [event(2, 'shift.waiting'), event(6, 'shift.resumed')], 4],
    ['a rate limit', [event(3, 'rate_limit.waiting', { waitMs: 2 * MINUTE })], 2],
    ['a rate limit that still lasts', [event(19, 'rate_limit.waiting', { waitMs: 5 * MINUTE })], 1],
    [
      'a rate limit cut short by a crash',
      [event(3, 'rate_limit.waiting', { waitMs: 10 * MINUTE }), event(5, 'shift.resumed')],
      2,
    ],
    [
      'a rate limit cut short by a stop',
      [
        event(3, 'rate_limit.waiting', { waitMs: 10 * MINUTE }),
        event(4, 'shift.stopped'),
        event(12, 'shift.started'),
      ],
      1,
    ],
    ['an unusable wait', [event(3, 'rate_limit.waiting', { waitMs: 'long' })], 0],
    [
      'both',
      [
        event(1, 'rate_limit.waiting', { waitMs: MINUTE }),
        event(3, 'shift.waiting'),
        event(5, 'shift.continued'),
      ],
      3,
    ],
  ])('counts %s', (_what, events, minutes) => {
    expect(waitedMsSince(events, at(0), at(20))).toBe(minutes * MINUTE);
  });

  it('lists each wait with what it was for', () => {
    const events = [
      event(1, 'rate_limit.waiting', { service: 'sonar', waitMs: MINUTE }),
      event(3, 'shift.waiting', { down: ['github'] }),
      event(5, 'shift.continued'),
      event(8, 'shift.waiting', { down: ['docker'] }),
    ];

    expect(waitsIn(events)).toEqual([
      { kind: 'RATE_LIMIT', from: at(1).getTime(), to: at(2).getTime(), services: ['sonar'] },
      { kind: 'OUTAGE', from: at(3).getTime(), to: at(5).getTime(), services: ['github'] },
      { kind: 'OUTAGE', from: at(8).getTime(), to: undefined, services: ['docker'] },
    ]);
  });

  it('counts only the part after the moment it is asked about', () => {
    const events = [event(1, 'shift.waiting'), event(9, 'shift.continued')];

    expect(waitedMsSince(events, at(4), at(20))).toBe(5 * MINUTE);
    expect(waitedMsSince(events, at(10), at(20))).toBe(0);
  });
});
