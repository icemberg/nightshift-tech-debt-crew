import type { ShiftEnding } from '../agents/shift.ts';
import { loadConfig, type Config } from '../config/schema.ts';
import { nightDate, shiftEnd } from '../domain/policies/night-date.ts';
import { SHIFT_CLEANED_UP_EVENT, SHIFT_STOPPED_EVENT } from '../domain/policies/shift-history.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { Leftovers, RunningShift, ShiftLock } from '../domain/ports/shift-lock.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { runChecks } from '../infrastructure/setup/setup-check.ts';
import { cleanUpFor } from './clean-target.ts';
import { createRunLog, createShiftLock } from './container.ts';
import { openShift, type NightOptions } from './create-shift.ts';
import { NO_SANDBOX_WARNING, summaryLines, type CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { sandboxChecks } from './setup-checks.ts';

/** Prints lines at once, for a command that runs for hours. */
export type Announce = (lines: readonly string[]) => void;

const ENDINGS: ReadonlyMap<ShiftEnding, string> = new Map<ShiftEnding, string>([
  ['SHIFT_OVER', 'The shift is over: SHIFT_END_TIME came'],
  ['BUDGET_REACHED', 'The shift stopped early: MAX_RUN_USD was reached'],
  ['CIRCUIT_OPEN', 'The shift stopped early: MAX_CONSECUTIVE_FAILURES failures in a row'],
  [
    'QUOTA_REACHED',
    'The shift stopped early: the aicredits wallet is empty, or the budget of its key is used up. Top up and start it again to go on',
  ],
  ['RATE_LIMITED', 'The shift stopped early: a service asked to wait past SHIFT_END_TIME'],
  [
    'TESTS_CANNOT_RUN',
    'The shift stopped early: Maven misses files that the offline sandbox needs. Run: npm start -- prefetch',
  ],
  [
    'TOO_LATE',
    'Nothing was done: SHIFT_END_TIME is past and the next night begins 6 hours after it. Set a later SHIFT_END_TIME to start now',
  ],
]);

/** A person must do something before another shift can go on. */
const FAILED_ENDINGS: ReadonlySet<ShiftEnding> = new Set<ShiftEnding>([
  'CIRCUIT_OPEN',
  'TESTS_CANNOT_RUN',
]);

/**
 * Runs one night, if no other shift runs. A dry run does the same work, paid model and Tirion runs included, but
 * never pushes and opens no pull request; its ledger, log and report go in folders of their own.
 */
export async function shiftCommand(
  env: Environment,
  platform: Platform,
  announce: Announce,
  dryRun: boolean,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const problems = await sandboxProblems(config, platform);
  if (problems.length > 0) {
    const lines = ['The shift did not start: its test sandbox is not ready', ...problems];
    return { lines, exitCode: 1 };
  }
  const lock = createShiftLock(config, platform);
  const { night } = nightOptions(config, platform, dryRun);
  const attempt = await lock.acquire(night, () => {
    void platform.shutDown.stop('stop_command');
  });
  if (attempt.kind === 'REFUSED') {
    return { lines: [`Another shift runs already ${described(attempt.running)}`], exitCode: 1 };
  }
  return runLocked(config, platform, announce, { dryRun, lock, leftovers: attempt.leftovers });
}

interface LockedNight {
  readonly dryRun: boolean;
  readonly lock: ShiftLock;
  readonly leftovers: Leftovers;
}

/** Runs the night while this process holds the lock, and releases it however the night ends. */
async function runLocked(
  config: Config,
  platform: Platform,
  announce: Announce,
  { dryRun, lock, leftovers }: LockedNight,
): Promise<CommandOutput> {
  const options = nightOptions(config, platform, dryRun);
  const runLog = createRunLog(config, platform, options.night);
  const ended = platform.shutDown.during(stoppable(runLog, lock));
  try {
    const cleaned = await cleanUpFor(config, platform, lock, leftovers);
    if (cleaned.fixerRuns.length + cleaned.gitSettings.length > 0) {
      await runLog.append({ level: 'warn', event: SHIFT_CLEANED_UP_EVENT, data: { ...cleaned } });
    }
    announce(startLines(config, options));
    const output = await runNight(config, platform, { ...options, fixerRuns: lock });
    // Every test run has returned. After a stop or an error one may still go on, so then they stay noted.
    await lock.forgetContainers();
    return output;
  } finally {
    ended();
    await lock.release();
  }
}

/** The night that `now` belongs to. */
export function nightOptions(
  config: Config,
  { clock }: Platform,
  dryRun: boolean,
): Omit<NightOptions, 'fixerRuns'> {
  const now = clock.now();
  const date = nightDate(now, config.SHIFT_END_TIME);
  const night = dryRun ? `${date}-dry-run` : date;
  return { night, endsAt: shiftEnd(now, config.SHIFT_END_TIME), dryRun };
}

export function described({ night, pid }: RunningShift): string {
  return `(night ${night}, process ${String(pid)}). To stop it: npm start -- stop`;
}

function stoppable(runLog: RunLog, lock: ShiftLock) {
  return {
    stopped: (by: string) =>
      runLog.append({ level: 'info', event: SHIFT_STOPPED_EVENT, data: { by } }),
    release: () => lock.release(),
  };
}

function startLines(
  config: Config,
  { night, endsAt, dryRun }: Omit<NightOptions, 'fixerRuns'>,
): readonly string[] {
  return [
    `Night ${night}: the shift takes new work until ${endsAt.toLocaleString('en-GB')}`,
    ...(dryRun ? ['Dry run: models and Tirion are paid for, but nothing is pushed'] : []),
    ...(config.TEST_SANDBOX === 'local' ? [`Warning: ${NO_SANDBOX_WARNING}`] : []),
    'Stop it with Ctrl+C or: npm start -- stop. The same command then goes on where it stopped',
  ];
}

/** What is wrong with the sandbox. Asked first: a night that cannot test its fixes must not pay for them. */
async function sandboxProblems(config: Config, platform: Platform): Promise<readonly string[]> {
  const results = await runChecks(sandboxChecks(platform, config.TEST_SANDBOX));
  return results.filter(({ ok }) => !ok).map(({ name, detail }) => `${name}: ${detail}`);
}

async function runNight(
  config: Config,
  platform: Platform,
  options: NightOptions,
): Promise<CommandOutput> {
  const open = await openShift(config, platform, options);
  try {
    const ending = await open.shift.run();
    const lines = [ENDINGS.get(ending) ?? ending];
    if (ending === 'TOO_LATE') {
      return { lines, exitCode: 1 };
    }
    const summary = summaryLines(await open.crew.buildNightSummary.execute());
    return { lines: [...lines, ...summary], exitCode: FAILED_ENDINGS.has(ending) ? 1 : 0 };
  } finally {
    open.close();
  }
}
