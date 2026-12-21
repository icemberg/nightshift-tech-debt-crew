import { describe, expect, it } from 'vitest';

import { lastScoutRound, roomInRound } from '../../../src/domain/policies/scout-round.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';
import { NOW } from '../../support/domain.ts';

function anEvent(event: string, data: RunEvent['data'] = {}, ts = NOW): RunEvent {
  return { level: 'info', event, data, ts: ts.toISOString() };
}

const started = (tasksBefore: unknown, ts = NOW): RunEvent =>
  anEvent('scout.started', { tasksBefore }, ts);

describe('lastScoutRound', () => {
  it('knows no round before the first one starts', () => {
    expect(lastScoutRound([])).toBeUndefined();
    expect(lastScoutRound([anEvent('shift.started'), anEvent('scout.selected')])).toBeUndefined();
  });

  it('gives the latest round, with its start and the tasks before it', () => {
    const later = new Date(NOW.getTime() + 60_000);
    const events = [started(0), anEvent('scout.selected'), started(3, later)];

    expect(lastScoutRound(events)).toEqual({
      startedAt: later.getTime(),
      tasksBefore: 3,
      isFinished: false,
    });
  });

  it.each([
    ['scout.selected', true],
    ['scout.failed', false],
    ['scout.fallback', false],
    ['shift.ended', false],
  ])('after %s its finished state is %s', (event, isFinished) => {
    expect(lastScoutRound([started(0), anEvent(event)])).toMatchObject({ isFinished });
  });

  it.each([undefined, null, 'two', -1, 1.5, Number.NaN])(
    'reads the unusable count %s as 0, so every task of the night counts',
    (tasksBefore) => {
      expect(lastScoutRound([started(tasksBefore)])?.tasksBefore).toBe(0);
    },
  );
});

describe('roomInRound', () => {
  it.each<[string, readonly RunEvent[], number, number]>([
    ['the whole cap when the round has queued nothing', [started(4)], 4, 3],
    ['what a round cut short left', [started(4)], 6, 1],
    ['nothing when the round is full', [started(4)], 7, 0],
    ['nothing, never less, when it is over the cap', [started(4)], 9, 0],
    ['no more than the cap when tasks are missing', [started(4)], 2, 3],
    ['only the last round', [started(0), started(3)], 4, 2],
    ['every task when no round was logged', [], 2, 1],
  ])('counts %s', (_what, events, taskCount, room) => {
    expect(roomInRound(events, taskCount, 3)).toBe(room);
  });
});
