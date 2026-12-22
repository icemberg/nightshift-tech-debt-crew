import { loadConfig, type Config } from '../config/schema.ts';
import {
  isResumeCapReached,
  lastShift,
  MAX_NIGHT_RESUMES,
  SHIFT_NOT_RESUMED_EVENT,
  type LastShift,
} from '../domain/policies/shift-history.ts';
import type { RunEvent, RunLog } from '../domain/ports/run-log.ts';
import type { Service } from '../domain/ports/service-health.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { createRunLog, createServiceHealth, createShiftLock } from './container.ts';
import type { CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { serviceProbes } from './setup-checks.ts';
import { described, nightOptions, shiftCommand, type Announce } from './shift-command.ts';

const WHY_NOT: ReadonlyMap<LastShift, string> = new Map<LastShift, string>([
  ['NONE', 'no shift has run this night'],
  ['ENDED', 'the last shift ended by itself'],
  ['STOPPED', 'someone stopped the last shift; start it again with: npm start -- shift'],
]);

const GIVEN_UP = `the last shift broke off again after ${String(MAX_NIGHT_RESUMES)} resumes this night, so a person must look at its log; then go on with: npm start -- shift`;

/** Without these a resumed shift could only wait. */
const NEEDED: ReadonlySet<Service> = new Set<Service>(['internet', 'docker']);

/**
 * Goes on with a shift that a crash or a restart cut short, and only then. The system runs this every few
 * minutes, so doing nothing is no error and leaves no trace, except once when it gives up for the night.
 */
export async function resumeCommand(
  env: Environment,
  platform: Platform,
  announce: Announce,
): Promise<CommandOutput> {
  const why = await whyNotNow(loadConfig(env), platform);
  return why === undefined
    ? shiftCommand(env, platform, announce, false)
    : { lines: [`Nothing to resume: ${why}`], exitCode: 0 };
}

/** Says that `resume` has given up for this night, and why; undefined while it has not. */
export async function resumeGaveUp(
  config: Config,
  platform: Platform,
): Promise<string | undefined> {
  const { night } = nightOptions(config, platform, false);
  return isGivenUp(await createRunLog(config, platform, night).readAll())
    ? `resume does nothing more this night: ${GIVEN_UP}`
    : undefined;
}

function isGivenUp(events: readonly RunEvent[]): boolean {
  return lastShift(events) === 'CUT_SHORT' && isResumeCapReached(events);
}

/** Once: `resume` comes back every few minutes, and the log must not grow with each. */
async function logGivenUp(runLog: RunLog, events: readonly RunEvent[]): Promise<void> {
  if (!events.some(({ event }) => event === SHIFT_NOT_RESUMED_EVENT)) {
    const data = { resumes: MAX_NIGHT_RESUMES, reason: GIVEN_UP };
    await runLog.append({ level: 'error', event: SHIFT_NOT_RESUMED_EVENT, data });
  }
}

/** Asks the cheap questions first. */
async function whyNotNow(config: Config, platform: Platform): Promise<string | undefined> {
  const running = await createShiftLock(config, platform).running();
  if (running !== undefined) {
    return `another shift runs already ${described(running)}`;
  }
  const { night } = nightOptions(config, platform, false);
  const runLog = createRunLog(config, platform, night);
  const events = await runLog.readAll();
  const last = lastShift(events);
  if (last !== 'CUT_SHORT') {
    return WHY_NOT.get(last);
  }
  if (isGivenUp(events)) {
    await logGivenUp(runLog, events);
    return GIVEN_UP;
  }
  return whyNotOnThisMachine(config, platform);
}

async function whyNotOnThisMachine(
  config: Config,
  platform: Platform,
): Promise<string | undefined> {
  const isOnMains = await platform.isOnMainsPower();
  if (isOnMains !== true) {
    return isOnMains === false
      ? 'this machine runs on battery'
      : 'this machine does not say whether it is on mains power';
  }
  const down = await createServiceHealth(serviceProbes(config, platform)).down();
  const missing = down.find((service) => NEEDED.has(service));
  return missing === undefined ? undefined : `${missing} does not answer`;
}
