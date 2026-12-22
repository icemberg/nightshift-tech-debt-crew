import { describe, expect, it } from 'vitest';

import { crashesDuring, lastShift } from '../../../src/domain/policies/shift-history.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

/** Events by name; `task.taken AX-1` is about that task. */
function logOf(...names: readonly string[]): readonly RunEvent[] {
  return names.map((name) => {
    const [event = '', taskKey] = name.split(' ');
    return { ts: '2026-01-01T22:00:00.000Z', level: 'info', event, taskKey, data: {} };
  });
}

describe('lastShift', () => {
  it.each([
    ['a new night', [], 'NONE'],
    ['a night in which only the Scout was tried', ['scout.selected'], 'NONE'],
    ['a shift that broke off', ['shift.started', 'fix.started'], 'CUT_SHORT'],
    ['a resumed shift that broke off', ['shift.started', 'shift.resumed'], 'CUT_SHORT'],
    ['a shift that ended', ['shift.started', 'shift.ended', 'report.published'], 'ENDED'],
    ['a second one that broke off', ['shift.started', 'shift.ended', 'shift.started'], 'CUT_SHORT'],
    ['one that a person stopped', ['shift.started', 'shift.stopped', 'agent.ended'], 'STOPPED'],
    ['one started after a stop', ['shift.stopped', 'shift.started'], 'CUT_SHORT'],
  ])('of %s', (_what, names, expected) => {
    expect(lastShift(logOf(...names))).toBe(expected);
  });
});

describe('crashesDuring', () => {
  const TAKEN = 'task.taken AX-1';
  const LEFT = 'task.left AX-1';

  it.each([
    ['a task that ran through', [TAKEN, LEFT, 'shift.resumed'], 0],
    ['a crash during the task', [TAKEN, 'shift.resumed'], 1],
    ['two in a row', [TAKEN, 'shift.resumed', TAKEN, 'shift.resumed'], 2],
    ['a crash during another task', [TAKEN, LEFT, 'task.taken AX-2', 'shift.resumed'], 0],
    ['a stop, which is no crash', [TAKEN, 'shift.stopped', 'shift.started'], 0],
    ['a crash during the round before it', ['scout.started', 'shift.resumed', TAKEN], 0],
  ])('counts for a task: %s', (_what, names, expected) => {
    expect(crashesDuring(logOf(...names), 'AX-1')).toBe(expected);
  });

  it.each([
    ['a crash during the round', ['scout.started', 'shift.resumed', 'shift.resumed'], 2],
    ['none after it finished', ['scout.started', 'scout.selected', 'shift.resumed'], 0],
    ['none of a task', ['scout.started', TAKEN, 'shift.resumed'], 0],
    ['none of the round before', ['scout.started', 'shift.resumed', 'scout.started'], 0],
  ])('counts for the last Scout round: %s', (_what, names, expected) => {
    expect(crashesDuring(logOf(...names))).toBe(expected);
  });
});
