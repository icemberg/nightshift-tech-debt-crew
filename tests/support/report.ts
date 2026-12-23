import { BuildNightSummary } from '../../src/application/use-cases/build-night-summary.ts';
import { BuildReport } from '../../src/application/use-cases/build-report.ts';
import type { FixTaskState } from '../../src/domain/model/fix-task.ts';
import { summarizeNight, type NightExtras } from '../../src/domain/model/night-summary.ts';
import { NoGamingPolicy } from '../../src/domain/policies/no-gaming-policy.ts';
import { nightTroubles } from '../../src/domain/policies/night-troubles.ts';
import type { Report } from '../../src/domain/ports/report-publisher.ts';
import type { RunLog } from '../../src/domain/ports/run-log.ts';
import { FixedClock } from './fakes/fixed-clock.ts';
import { InMemoryTaskLedger } from './fakes/in-memory-task-ledger.ts';
import { nightFixes, nightTasks } from './night-fixture.ts';

export const SPEND = { estimatedUsd: 1.5, coveredUsd: 1.25, billableUsd: 0.25 };
/** A night without a crash, and with this spend. */
const QUIET_NIGHT: NightExtras = { recoveredCrashes: 0, spend: SPEND };
export const CREW = ['scout: openai:gpt-4.1, prompt version 1'];
/** The time zone of every test, whatever the machine has. */
export const TIME_ZONE = 'Asia/Kolkata';
export const PROJECT = { baseUrl: 'https://sonarcloud.io', projectKey: 'icemberg_jfreechart' };

/** A report about these tasks, of a night in which nothing went wrong unless `parts` says so. */
export function reportOf(
  tasks: readonly FixTaskState[],
  parts: Partial<Report> = {},
  extras: NightExtras = QUIET_NIGHT,
): Report {
  return {
    id: '2026-01-01',
    summary: summarizeNight(tasks, extras),
    troubles: nightTroubles([], []),
    timeline: undefined,
    reviews: { flagged: [], unchecked: 0 },
    narrative: 'Quiet.',
    crew: CREW,
    isBuiltAfterwards: false,
    ...parts,
  };
}

/** Builds the report of 2026-12-21 from its ledger, the diffs of its pull requests and this log. */
export async function firstNight(runLog: RunLog): Promise<BuildReport> {
  const ledger = new InMemoryTaskLedger();
  const fixes = nightFixes();
  const bySha = new Map<string | undefined, ReturnType<typeof fixes.get>>();
  for (const task of nightTasks()) {
    await ledger.save(task);
    bySha.set(task.currentAttempt?.commitSha, fixes.get(task.key));
  }
  const recordedFix = (sha: string) => {
    const diff = bySha.get(sha);
    return Promise.resolve(diff === undefined ? undefined : { diff, testFileTexts: new Map() });
  };
  const ports = { ledger, runLog, workspace: { recordedFix }, clock: new FixedClock() };
  const options = { crew: CREW, noGaming: new NoGamingPolicy() };
  return new BuildReport(ports, new BuildNightSummary(ports), options);
}
