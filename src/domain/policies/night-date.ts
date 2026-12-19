const MINUTES_PER_DAY = 24 * 60;

/** How long after SHIFT_END_TIME a new night begins: late enough to still read last night's report. */
const REST_MINUTES = 6 * 60;

/**
 * The night a moment belongs to, named after the local date on which that night began, e.g.
 * `2026-01-01`. With SHIFT_END_TIME 06:00 a night runs from noon to noon, so a restart at 02:00 and a
 * report at 07:00 still find the night that began the evening before.
 */
export function nightDate(now: Date, shiftEndTime: string): string {
  const [hours = 0, minutes = 0] = shiftEndTime.split(':').map(Number);
  const beginsAt = (hours * 60 + minutes + REST_MINUTES) % MINUTES_PER_DAY;
  const isBeforeBegin = now.getHours() * 60 + now.getMinutes() < beginsAt;
  const day = now.getDate() - (isBeforeBegin ? 1 : 0);
  // A day of 0 is the last day of the month before.
  const began = new Date(now.getFullYear(), now.getMonth(), day);
  return [began.getFullYear(), began.getMonth() + 1, began.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}
