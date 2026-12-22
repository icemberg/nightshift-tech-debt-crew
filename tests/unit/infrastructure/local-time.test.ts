import { describe, expect, it } from 'vitest';

import { localTimes } from '../../../src/infrastructure/report/local-time.ts';

const FROM = '2026-12-21T16:35:37.843Z';
const TO = '2026-12-22T00:30:06.919Z';

describe('localTimes', () => {
  it.each([
    ['Asia/Kolkata', '22:05 to 06:00 IST, UTC+05:30'],
    ['Asia/Calcutta', '22:05 to 06:00 IST, UTC+05:30'],
    ['Europe/Berlin', '17:35 to 01:30 CET, UTC+01:00'],
    ['America/New_York', '11:35 to 19:30 EST, UTC-05:00'],
    ['Europe/London', '16:35 to 00:30 GMT, UTC+00:00'],
    // No short name of its own.
    ['Asia/Singapore', '00:35 to 08:30 Asia/Singapore, UTC+08:00'],
    ['UTC', '16:35 to 00:30 UTC'],
  ])('labels a night in %s with its name and its offset', (zone, expected) => {
    expect(localTimes(zone).range(FROM, TO)).toBe(expected);
  });

  it('names both offsets of a night in which the clocks change', () => {
    expect(
      localTimes('Europe/Berlin').range('2026-10-24T22:00:00.000Z', '2026-10-25T04:00:00.000Z'),
    ).toBe('00:00 CEST, UTC+02:00 to 05:00 CET, UTC+01:00');
  });

  it('gives one moment with the name of the zone, or alone', () => {
    const times = localTimes('Asia/Kolkata');

    expect(times.at(FROM)).toBe('22:05 IST');
    expect(times.clock('2026-12-21T18:35:00.000Z')).toBe('00:05');
  });
});
