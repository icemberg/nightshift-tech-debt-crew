import type { AffectedIssue, NightTroubles } from '../../domain/policies/night-troubles.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';
import type { LocalTimes } from './local-time.ts';
import { duration } from './night-rows.ts';

// The sentences of the report, for every place it goes to. Plain text: each place escapes it in its own way.

/** `what` alone is enough for a short message. */
export interface TroubleLine {
  readonly what: string;
  readonly detail: string;
}

const MAX_LISTED = 8;
const PULL_REQUEST_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/;

/** The number and address of a pull request, and undefined for any other text: only this may become a link. */
export function pullRequestAt(
  url: string | undefined,
): { readonly number: string; readonly url: string } | undefined {
  const number = PULL_REQUEST_URL.exec(url ?? '')?.[1];
  return url === undefined || number === undefined ? undefined : { number, url };
}

/** `1 pull request`, `2 pull requests`. */
export function counted(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}

/** What a person has to do, in one line. */
export function headline({ summary, reviews }: Report): string {
  const decisions = summary.needsHuman.length;
  const flagged = reviews.flagged.length;
  if (decisions > 0) {
    const need = `${counted(decisions, 'issue')} ${decisions === 1 ? 'needs' : 'need'} your decision`;
    return flagged === 0 ? need : `${need}, ${counted(flagged, 'pull request')} a careful look`;
  }
  if (flagged > 0) {
    return `${counted(flagged, 'pull request')} ${flagged === 1 ? 'needs' : 'need'} a careful look`;
  }
  const ready = summary.ready.length;
  return ready === 0
    ? 'A quiet night: nothing needs you'
    : `Nothing needs a decision, ${counted(ready, 'pull request')} ${ready === 1 ? 'is' : 'are'} ready for review`;
}

/** What went wrong, one line for each kind; none when nothing did. */
export function troubleLines(
  { troubles, summary }: Report,
  times: LocalTimes,
): readonly TroubleLine[] {
  return [
    ...lostRoundLines(troubles, summary.times?.scoutRounds, times),
    ...outageLines(troubles, times),
    ...rateLimitLines(troubles),
    ...crewLines(troubles, times),
  ];
}

function crewLines(
  { failedAttempts, restarts, unfinished, isBreakerOpen }: NightTroubles,
  times: LocalTimes,
): readonly TroubleLine[] {
  const them = unfinished.length === 1 ? 'it' : 'them';
  return [
    ...lineFor(
      failedAttempts.length,
      `${counted(failedAttempts.length, 'fix attempt')} failed`,
      names(failedAttempts),
    ),
    ...lineFor(
      restarts.length,
      `The crew restarted ${restarts.length === 1 ? 'once' : `${String(restarts.length)} times`}`,
      listed(restarts.map((at) => times.at(at))),
    ),
    ...lineFor(
      unfinished.length,
      `${counted(unfinished.length, 'issue')} could not be finished, for reasons that say nothing about ${them}`,
      names(unfinished),
    ),
    ...lineFor(
      Number(isBreakerOpen),
      'The night ended early',
      'too many steps failed in a row for reasons outside the crew',
    ),
  ];
}

function lineFor(count: number, what: string, detail: string): readonly TroubleLine[] {
  return count === 0 ? [] : [{ what, detail }];
}

function lostRoundLines(
  { lostRounds }: NightTroubles,
  rounds: number | undefined,
  times: LocalTimes,
): readonly TroubleLine[] {
  const lost = lostRounds.length;
  const all = String(Math.max(lost, rounds ?? 0));
  return lineFor(
    lost,
    `${String(lost)} of ${all} Scout rounds ${lost === 1 ? 'was' : 'were'} lost`,
    listed(
      lostRounds.map(({ at, why }) => `${times.at(at)}, ${why}`),
      '; ',
    ),
  );
}

function outageLines({ outages }: NightTroubles, times: LocalTimes): readonly TroubleLine[] {
  const lengths = outages.map(({ from, to }) => Date.parse(to) - Date.parse(from));
  const together = `${outages.length === 1 ? '' : 'together '}${duration(sum(lengths))}`;
  const each = outages.map(
    ({ from, to, services }) =>
      `${times.at(from)} for ${duration(Date.parse(to) - Date.parse(from))}${servicesText(services)}`,
  );
  return lineFor(
    outages.length,
    `${counted(outages.length, 'outage')}, ${together}`,
    listed(each, '; '),
  );
}

/** ` (internet, github)`, or nothing when the log does not say. */
export function servicesText(services: readonly string[]): string {
  return services.length === 0 ? '' : ` (${services.join(', ')})`;
}

function rateLimitLines({ rateLimits }: NightTroubles): readonly TroubleLine[] {
  const waits = sum(rateLimits.map((limit) => limit.waits));
  const waited = duration(sum(rateLimits.map(({ waitedMs }) => waitedMs)));
  return lineFor(
    waits,
    `${counted(waits, 'wait')} for a rate limit, ${waits === 1 ? '' : 'together '}${waited}`,
    listed(rateLimits.map(({ service, waitedMs }) => `${service} ${duration(waitedMs)}`)),
  );
}

/** Each name once, with how often it stands for something. */
function names(issues: readonly AffectedIssue[]): string {
  const counts = new Map<string, number>();
  for (const { name } of issues) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return listed(
    [...counts].map(([name, count]) => (count === 1 ? name : `${name} (${String(count)} times)`)),
  );
}

function listed(items: readonly string[], separator = ', '): string {
  const left = items.length - MAX_LISTED;
  const shown = items.slice(0, MAX_LISTED).join(separator);
  return left > 0 ? `${shown}${separator}and ${String(left)} more` : shown;
}

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}
