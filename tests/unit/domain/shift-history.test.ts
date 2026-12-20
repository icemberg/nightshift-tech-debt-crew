import { describe, expect, it } from 'vitest';

import { wasCutShort } from '../../../src/domain/policies/shift-history.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';

function logOf(...names: readonly string[]): readonly RunEvent[] {
  return names.map((event) => ({ ts: '2026-01-01T22:00:00.000Z', level: 'info', event, data: {} }));
}

describe('wasCutShort', () => {
  it.each([
    ['a new night', [], false],
    ['a night in which only the Scout was tried', ['scout.selected'], false],
    ['a shift that stopped in the middle', ['shift.started', 'fix.started'], true],
    ['a shift that was resumed and stopped again', ['shift.started', 'shift.resumed'], true],
    ['a shift that ended', ['shift.started', 'shift.ended', 'report.published'], false],
    ['a second shift that stopped', ['shift.started', 'shift.ended', 'shift.started'], true],
  ])('for %s', (_what, names, expected) => {
    expect(wasCutShort(logOf(...names))).toBe(expected);
  });
});
