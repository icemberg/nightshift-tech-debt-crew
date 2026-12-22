/** Shows ISO dates in one time zone, always with its name or beside it. */
export interface LocalTimes {
  /** `22:05`, for a place that names the zone next to it. */
  clock(iso: string): string;
  /** `22:05 IST`. */
  at(iso: string): string;
  /** `22:05 to 06:00 IST, UTC+05:30`. */
  range(from: string, to: string): string;
}

// Each knows the short names of its own part of the world only; the others say `GMT+5:30`.
const LOCALES = ['en-US', 'en-GB', 'en-IN', 'en-AU'];
const NO_NAME = /^(?:GMT|UTC)[+-]/;

export function localTimes(timeZone: string): LocalTimes {
  const format = new Intl.DateTimeFormat('en-GB', {
    ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    timeZone,
  });
  const clock = (iso: string): string => format.format(new Date(iso));
  const name = (iso: string): string =>
    LOCALES.map((locale) => zonePart(locale, 'short', timeZone, iso)).find(
      (text) => !NO_NAME.test(text),
    ) ?? timeZone;
  const label = (iso: string): string => {
    const offset = zonePart('en-US', 'longOffset', timeZone, iso).replace('GMT', 'UTC');
    const full = offset === 'UTC' ? 'UTC+00:00' : offset;
    return name(iso) === 'UTC' ? 'UTC' : `${name(iso)}, ${full}`;
  };
  return Object.freeze({
    clock,
    at: (iso: string) => `${clock(iso)} ${name(iso)}`,
    range: (from: string, to: string) =>
      // The clocks may change during a night.
      label(from) === label(to)
        ? `${clock(from)} to ${clock(to)} ${label(to)}`
        : `${clock(from)} ${label(from)} to ${clock(to)} ${label(to)}`,
  });
}

function zonePart(
  locale: string,
  timeZoneName: 'short' | 'longOffset',
  timeZone: string,
  iso: string,
): string {
  const parts = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName }).formatToParts(
    new Date(iso),
  );
  return parts.find(({ type }) => type === 'timeZoneName')?.value ?? timeZone;
}
