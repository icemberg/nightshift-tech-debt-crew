import { describe, expect, it } from 'vitest';

import { nightTimes } from '../../../src/domain/policies/night-times.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';
import { NOW } from '../../support/domain.ts';

const at = (minute: number): string => new Date(NOW.getTime() + minute * 60_000).toISOString();

function event(minute: number, name: string, data: Record<string, unknown> = {}): RunEvent {
  return { ts: at(minute), level: 'info', event: name, data };
}

describe('nightTimes', () => {
  it('is not known for a night without a shift', () => {
    expect(nightTimes([])).toBeUndefined();
    expect(nightTimes([event(0, 'scout.selected')])).toBeUndefined();
  });

  it('goes from the start of the first shift to its last sign of life before the report', () => {
    const times = nightTimes([
      event(1, 'shift.started'),
      event(60, 'shift.stopped'),
      event(90, 'shift.started'),
      event(100, 'task.left'),
      event(101, 'report.published'),
    ]);

    expect(times).toMatchObject({ startedAt: at(1), endedAt: at(100) });
  });

  it('does not go on because resume later said that it gives up', () => {
    const times = nightTimes([
      event(0, 'shift.started'),
      event(30, 'task.taken'),
      event(90, 'shift.not_resumed'),
    ]);

    expect(times).toMatchObject({ endedAt: at(30) });
  });

  it('does not go on while the message about it waits for a rate limit', () => {
    const times = nightTimes([
      event(0, 'shift.started'),
      event(30, 'task.left'),
      event(31, 'report.discord_waiting', { waitMs: 300_000 }),
      event(36, 'spend.recorded'),
      event(37, 'shift.ended'),
    ]);

    expect(times).toMatchObject({ endedAt: at(30), waits: 0 });
  });

  it('goes on when another shift begins after that', () => {
    const times = nightTimes([
      event(0, 'shift.started'),
      event(31, 'report.discord_waiting', { waitMs: 300_000 }),
      event(37, 'shift.ended'),
      event(60, 'shift.started'),
      event(90, 'task.left'),
    ]);

    expect(times).toMatchObject({ endedAt: at(90) });
  });

  it('counts the rounds of the Scout, and those that never finished', () => {
    const times = nightTimes([
      event(0, 'shift.started'),
      event(0, 'scout.started'),
      event(1, 'scout.selected'),
      event(30, 'scout.started'),
      event(31, 'scout.failed'),
      event(60, 'scout.started'),
      event(61, 'scout.selected'),
    ]);

    expect(times).toMatchObject({ scoutRounds: 3, lostScoutRounds: 1 });
  });

  it('adds up the waits for an outage and for a rate limit', () => {
    const times = nightTimes([
      event(0, 'shift.started'),
      event(10, 'shift.waiting'),
      event(20, 'shift.continued'),
      event(30, 'rate_limit.waiting', { waitMs: 120_000 }),
      event(40, 'shift.ended'),
    ]);

    expect(times).toMatchObject({ waits: 2, waitedMs: 12 * 60_000 });
  });
});
