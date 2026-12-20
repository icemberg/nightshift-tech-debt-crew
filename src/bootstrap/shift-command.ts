import type { ShiftEnding } from '../agents/shift.ts';
import { loadConfig } from '../config/schema.ts';
import { nightDate, shiftEnd } from '../domain/policies/night-date.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import type { Platform } from './container.ts';
import { openShift } from './create-shift.ts';
import { NO_SANDBOX_WARNING, summaryLines, type CommandOutput } from './output.ts';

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
  ['RATE_LIMITED', 'The shift stopped early: aicredits asked to wait past SHIFT_END_TIME'],
  [
    'TOO_LATE',
    'Nothing was done: SHIFT_END_TIME is past and the next night begins 6 hours after it. Set a later SHIFT_END_TIME to start now',
  ],
]);

/**
 * Runs one night. A dry run does the same work, paid model and Tirion runs included, but never pushes and
 * opens no pull request; its ledger, log and report go in folders of their own.
 */
export async function shiftCommand(
  env: Environment,
  platform: Platform,
  announce: Announce,
  dryRun: boolean,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const now = platform.clock.now();
  const date = nightDate(now, config.SHIFT_END_TIME);
  const night = dryRun ? `${date}-dry-run` : date;
  const endsAt = shiftEnd(now, config.SHIFT_END_TIME);
  announce([
    `Night ${night}: the shift takes new work until ${endsAt.toLocaleString('en-GB')}`,
    ...(dryRun ? ['Dry run: models and Tirion are paid for, but nothing is pushed'] : []),
    `Warning: ${NO_SANDBOX_WARNING}`,
    'Stop it with Ctrl+C; the same command then goes on where it stopped',
  ]);
  const open = await openShift(config, platform, { night, endsAt, dryRun });
  try {
    const ending = await open.shift.run();
    const lines = [ENDINGS.get(ending) ?? ending];
    if (ending === 'TOO_LATE') {
      return { lines, exitCode: 1 };
    }
    const summary = summaryLines(await open.crew.buildNightSummary.execute());
    return { lines: [...lines, ...summary], exitCode: ending === 'CIRCUIT_OPEN' ? 1 : 0 };
  } finally {
    open.close();
  }
}
