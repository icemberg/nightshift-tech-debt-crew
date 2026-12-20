import { describe, expect, it } from 'vitest';

import { nightDate, shiftEnd } from '../../../src/domain/policies/night-date.ts';

/** A local time: the night follows the clock on the wall, not UTC. */
function at(month: number, day: number, hours: number, minutes = 0): Date {
  return new Date(2026, month - 1, day, hours, minutes);
}

describe('nightDate', () => {
  it.each([
    ['the evening', at(3, 10, 22)],
    ['just before midnight', at(3, 10, 23, 59)],
    ['after midnight', at(3, 11, 0)],
    ['a restart at 02:00', at(3, 11, 2)],
    ['the report at 07:00', at(3, 11, 7)],
    ['the last minute before noon', at(3, 11, 11, 59)],
    ['the first minute, at noon', at(3, 10, 12)],
  ])('counts %s to the night that began on 10 March', (_when, now) => {
    expect(nightDate(now, '06:00')).toBe('2026-03-10');
  });

  it('begins a new night at noon', () => {
    expect(nightDate(at(3, 11, 12), '06:00')).toBe('2026-03-11');
  });

  it.each([
    ['a month', at(3, 1, 2), '2026-02-28'],
    ['a year', at(1, 1, 2), '2025-12-31'],
  ])('goes back over the start of %s', (_what, now, expected) => {
    expect(nightDate(now, '06:00')).toBe(expected);
  });

  it.each([
    ['20:00', at(3, 11, 1, 59), '2026-03-10'],
    ['20:00', at(3, 11, 2), '2026-03-11'],
    ['20:00', at(3, 11, 19), '2026-03-11'],
    ['23:59', at(3, 11, 5, 58), '2026-03-10'],
    ['23:59', at(3, 11, 5, 59), '2026-03-11'],
  ])('also works for a shift that ends at %s (%s)', (shiftEndTime, now, expected) => {
    expect(nightDate(now, shiftEndTime)).toBe(expected);
  });
});

describe('shiftEnd', () => {
  it.each([
    ['in the evening', at(3, 10, 22), '06:00', at(3, 11, 6)],
    ['after midnight', at(3, 11, 2), '06:00', at(3, 11, 6)],
    ['in the first minute of the night', at(3, 10, 12), '06:00', at(3, 11, 6)],
    ['after the end, until the next night begins', at(3, 11, 9), '06:00', at(3, 11, 6)],
    ['on the last day of a month', at(3, 31, 23), '06:30', at(4, 1, 6, 30)],
    ['for a shift that ends in the evening', at(3, 11, 3), '20:00', at(3, 11, 20)],
    ['for a shift that ends before midnight', at(3, 11, 6), '23:59', at(3, 11, 23, 59)],
    ['for a shift that ends at midnight', at(3, 11, 7), '00:00', at(3, 12, 0)],
  ])('is the end of the same night %s', (_when, now, endTime, expected) => {
    expect(shiftEnd(now, endTime)).toEqual(expected);
  });
});
