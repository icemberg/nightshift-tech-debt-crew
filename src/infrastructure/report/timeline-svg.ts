import type { TaskStatus } from '../../domain/model/task-status.ts';
import type { IssueSpan, NightTimeline } from '../../domain/policies/night-timeline.ts';
import type { LocalTimes } from './local-time.ts';
import { markup, type Markup } from './markup.ts';
import { duration } from './night-rows.ts';
import { counted, servicesText } from './report-words.ts';

// Across, everything is in percent and down in pixels, with text of one size: so one picture fits a phone and a
// wide screen, and stays readable on both.

const AXIS_PX = 40;
const ROW_PX = 18;
const GAP_PX = 6;
/** The narrowest screen, and the usual width of one character: they decide where a label fits. */
const NARROW_PX = 320;
const CHAR_PX = 5.2;
const MAX_NAME_CHARS = 24;
/** A night that breaks all the time still gives a picture. What went wrong lists them too. */
const MAX_MARKS = 20;

const QUARTER_MS = 15 * 60_000;
const HOUR_MS = 4 * QUARTER_MS;

const OUTCOMES: Readonly<Partial<Record<TaskStatus, readonly [words: string, tone: string]>>> = {
  READY: ['ready', 'ready'],
  MERGED: ['merged', 'ready'],
  NEEDS_HUMAN: ['needs you', 'human'],
  SKIPPED: ['skipped', 'other'],
};

/** A label beside the stretch of time it is about. */
interface Row {
  readonly from: number;
  readonly to: number;
  readonly label: string;
  readonly tone: '' | 'bad' | 'warn';
  /** The bar of an issue; a mark has none, since its line or shade goes over all rows. */
  readonly bar?: string;
}

/** Draws the night. `flagged` holds the keys of the issues whose pull request needs a careful review. */
export function timelineSvg(
  timeline: NightTimeline,
  flagged: ReadonlySet<string>,
  times: LocalTimes,
): Markup {
  const start = Date.parse(timeline.from);
  const span = Math.max(1, Date.parse(timeline.to) - start);
  const x = (iso: string): number =>
    Math.min(100, Math.max(0, ((Date.parse(iso) - start) / span) * 100));
  const rows = [
    ...timeline.issues.map((issue) => issueRow(issue, flagged.has(issue.key), x)),
    ...markRows(timeline, times, x).slice(0, MAX_MARKS),
  ];
  const drawn = drawRows(rows);
  const bottom = drawn.bottom + GAP_PX;
  const title = `Timeline, ${times.range(timeline.from, timeline.to)}: ${counted(timeline.rounds.length, 'Scout round')}, ${counted(timeline.issues.length, 'issue')}, ${counted(timeline.outages.length, 'outage')}`;
  return markup`<svg width="100%" height="${bottom}" role="img" aria-label="${title}">
${[...background(timeline, bottom, times, x), ...drawn.shapes]}
</svg>`;
}

function issueRow(issue: IssueSpan, isFlagged: boolean, x: (iso: string) => number): Row {
  const { name, status, pullRequest, from, to } = issue;
  const [words, bar] = new Map(Object.entries(OUTCOMES)).get(status) ?? ['not finished', 'other'];
  const short = name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}\u2026` : name;
  const pr = pullRequest === undefined ? '' : ` #${String(pullRequest)}`;
  return {
    ...{ from: x(from), to: x(to), bar },
    label: `${short}, ${words}${pr}${isFlagged ? ', review carefully' : ''}`,
    tone: status === 'NEEDS_HUMAN' ? 'bad' : isFlagged ? 'warn' : '',
  };
}

function markRows(
  { rounds, outages, restarts }: NightTimeline,
  times: LocalTimes,
  x: (iso: string) => number,
): readonly Row[] {
  const at = (iso: string, label: string): Row => {
    return { from: x(iso), to: x(iso), label: `${label}, ${times.clock(iso)}`, tone: 'bad' };
  };
  return [
    ...rounds.filter(({ isLost }) => isLost).map((round) => at(round.at, 'Scout round lost')),
    ...outages.map(({ from, to, services }): Row => {
      const length = duration(Date.parse(to) - Date.parse(from));
      const label = `Outage, ${length}${servicesText(services)}`;
      return { from: x(from), to: x(to), label, tone: '' };
    }),
    ...restarts.map((iso) => at(iso, 'Restart')),
  ];
}

function background(
  { from, to, rounds, outages, restarts }: NightTimeline,
  bottom: number,
  times: LocalTimes,
  x: (iso: string) => number,
): readonly Markup[] {
  const line = (iso: string, kind: string): Markup =>
    markup`<line class="${kind}" x1="${percent(x(iso))}" x2="${percent(x(iso))}" y1="${AXIS_PX - 4}" y2="${bottom}"/>`;
  const lost = rounds.filter(({ isLost }) => isLost).map(({ at }) => at);
  return [
    ...outages.map((outage) => {
      const width = percent(x(outage.to) - x(outage.from));
      return markup`<rect class="shade" x="${percent(x(outage.from))}" y="${AXIS_PX - 4}" width="${width}" height="${bottom - AXIS_PX + 4}"/>`;
    }),
    ...hours(from, to, times).flatMap((iso) => [
      line(iso, 'grid'),
      markup`<text class="hour" x="${percent(x(iso))}" y="12" text-anchor="middle">${times.clock(iso)}</text>`,
    ]),
    ...[...lost, ...restarts].map((iso) => line(iso, 'mark')),
    ...rounds.map(({ at, isLost }) => {
      return markup`<circle class="${isLost ? 'round lost' : 'round'}" cx="${percent(x(at))}" cy="26" r="4"/>`;
    }),
  ];
}

/** The full hours of the local clock, far enough apart to read and not at the very edge. */
function hours(from: string, to: string, times: LocalTimes): readonly string[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  const margin = (end - start) * 0.04;
  const found: string[] = [];
  // Some zones are half or three quarters of an hour off, so a full hour there is none in UTC.
  for (let at = Math.ceil(start / QUARTER_MS) * QUARTER_MS; at < end - margin; at += QUARTER_MS) {
    const iso = new Date(at).toISOString();
    if (at > start + margin && times.clock(iso).endsWith(':00')) {
      found.push(iso);
    }
  }
  const step = Math.ceil((end - start) / HOUR_MS / 8);
  return found.filter((_iso, index) => index % step === 0);
}

/** Puts each label beside its bar, on the side with room, or on a line of its own above it. */
function drawRows(rows: readonly Row[]): {
  readonly shapes: readonly Markup[];
  readonly bottom: number;
} {
  let y = AXIS_PX;
  const shapes = rows.flatMap((row) => {
    const needs = row.label.length * CHAR_PX + GAP_PX;
    const fits = (room: number): boolean => needs <= (room / 100) * NARROW_PX;
    const isRight = fits(100 - row.to);
    const isAlone = !isRight && !fits(row.from);
    const place = isAlone
      ? { x: row.from < 50 ? 0 : 100, dx: 0, isStart: row.from < 50 }
      : { x: isRight ? row.to : row.from, dx: isRight ? GAP_PX : -GAP_PX, isStart: isRight };
    const text = markup`<text class="${row.tone}" x="${percent(place.x)}" dx="${place.dx}" y="${y + 12}" text-anchor="${place.isStart ? 'start' : 'end'}">${row.label}</text>`;
    y += isAlone && row.bar !== undefined ? ROW_PX : 0;
    const bar = barOf(row, y);
    y += ROW_PX;
    return [...bar, text];
  });
  return { shapes, bottom: y };
}

function barOf({ bar, from, to }: Row, y: number): readonly Markup[] {
  return bar === undefined
    ? []
    : [
        markup`<rect class="bar ${bar}" x="${percent(from)}" y="${y + 4}" width="${percent(to - from)}" height="8"/>`,
      ];
}

function percent(value: number): string {
  return `${value.toFixed(2)}%`;
}
