import type { NightSummary } from '../../domain/model/night-summary.ts';
import type { NightTimes } from '../../domain/policies/night-times.ts';
import type { LeftOutRule } from '../../domain/policies/rule-record.ts';

// The numbers of a night as labelled rows, for the report and the terminal. A row that would say 0 is left out.

export type Row = readonly [label: string, value: string];

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

/** Only the statuses that some task has. */
export function statusRows({ countsByStatus }: NightSummary): readonly Row[] {
  return Object.entries(countsByStatus)
    .filter(([, count]) => count > 0)
    .map(([status, count]): Row => [status, String(count)]);
}

export function timeRows({ times, recoveredCrashes }: NightSummary): readonly Row[] {
  return [
    ...(times === undefined ? [] : clockRows(times)),
    ...(recoveredCrashes === 0 ? [] : [['Recovered crashes', String(recoveredCrashes)] as const]),
  ];
}

function clockRows(times: NightTimes): readonly Row[] {
  const { startedAt, endedAt, scoutRounds, lostScoutRounds, waits, waitedMs } = times;
  const lost = lostScoutRounds === 0 ? '' : `, ${String(lostScoutRounds)} of them lost`;
  const waited = `${duration(waitedMs)} in ${String(waits)} wait${waits === 1 ? '' : 's'}`;
  return [
    ['Started', utc(startedAt)],
    ['Ended', utc(endedAt)],
    ['Duration', duration(Date.parse(endedAt) - Date.parse(startedAt))],
    ...(scoutRounds === 0 ? [] : [['Scout rounds', `${String(scoutRounds)}${lost}`] as const]),
    ...(waits === 0 ? [] : [['Waited for an outage or a rate limit', waited] as const]),
  ];
}

export function spendRows({ spend }: NightSummary): readonly Row[] {
  const { estimatedUsd, coveredUsd, billableUsd, unknown } = spend;
  const amounts = [
    ['Spend, full estimate', estimatedUsd],
    ['Spend covered by a subscription', coveredUsd],
    ['Spend, billable', billableUsd],
  ] as const;
  return [
    ...amounts.filter(([, usd]) => usd > 0).map(([label, usd]): Row => [label, dollars(usd)]),
    ...(unknown === undefined
      ? []
      : [
          [
            'Runs of unknown cost, at their worst case',
            `${String(unknown.runs)}, together ${dollars(unknown.usd)}`,
          ] as const,
        ]),
  ];
}

/** Why the crew took no more issues of a rule. */
export function leftOutReason({ keys }: LeftOutRule): string {
  return `${String(keys.length)} fixes in a row failed (${keys.join(', ')}), so later rounds took no more of its issues.`;
}

/** `java:S1118, 2 issues`. */
export function groupTitle(rule: string, issues: number): string {
  return `${rule}, ${String(issues)} issue${issues === 1 ? '' : 's'}`;
}

function dollars(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

function utc(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

/** `$0.07`. An amount too small for that is not shown as nothing. */
export function roundDollars(usd: number): string {
  return usd > 0 && usd < 0.005 ? 'under $0.01' : `$${usd.toFixed(2)}`;
}

export function duration(ms: number): string {
  if (ms < MINUTE_MS) {
    return `${String(Math.floor(ms / SECOND_MS))} s`;
  }
  const minutes = Math.floor(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  return `${hours === 0 ? '' : `${String(hours)} h `}${String(minutes % 60)} min`;
}
