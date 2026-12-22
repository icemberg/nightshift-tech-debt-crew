import { loadConfig, type Config } from '../config/schema.ts';
import { lastShift, type LastShift } from '../domain/policies/shift-history.ts';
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

/** Without these a resumed shift could only wait. */
const NEEDED: ReadonlySet<Service> = new Set<Service>(['internet', 'docker']);

/**
 * Goes on with a shift that a crash or a restart cut short, and only then. The system runs this every few
 * minutes, so doing nothing is no error and leaves no trace.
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

/** Asks the cheap questions first. */
async function whyNotNow(config: Config, platform: Platform): Promise<string | undefined> {
  const running = await createShiftLock(config, platform).running();
  if (running !== undefined) {
    return `another shift runs already ${described(running)}`;
  }
  const { night } = nightOptions(config, platform, false);
  const last = lastShift(await createRunLog(config, platform, night).readAll());
  if (last !== 'CUT_SHORT') {
    return WHY_NOT.get(last);
  }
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
