import { InvalidConfigError, loadConfig, type Config } from '../config/schema.ts';
import type { Leftovers, RunningShift, ShiftLock } from '../domain/ports/shift-lock.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { cleanUpAfterCrash, type CleanedUp } from '../infrastructure/setup/crash-cleanup.ts';
import { createSettingsNote, createShiftLock } from './container.ts';
import type { Platform } from './platform.ts';

/** Clears away what a crash left, for the holder of the lock, before anything runs git in the target. */
export function cleanUpFor(
  config: Config,
  platform: Platform,
  lock: ShiftLock,
  leftovers: Leftovers,
): Promise<CleanedUp> {
  const note = createSettingsNote(config, platform);
  return cleanUpAfterCrash({ runner: platform.runner, note, lock }, leftovers);
}

/**
 * For the commands that run git in the target without a shift: when the last one crashed while the fixer worked,
 * git would run what the fixer's settings name. Does nothing while a shift runs, whose settings are its own.
 */
export async function cleanTargetFirst(env: Environment, platform: Platform): Promise<void> {
  const config = validConfig(env);
  if (config === undefined || !(await createSettingsNote(config, platform).exists())) {
    return;
  }
  await withoutShift(config, platform, '', () => Promise.resolve());
}

export type AloneResult<T> =
  | { readonly kind: 'DONE'; readonly value: T }
  | { readonly kind: 'REFUSED'; readonly running: RunningShift };

/** Does work that starts no fixer and no container in a clean target, and keeps every shift out meanwhile. */
export async function withoutShift<T>(
  config: Config,
  platform: Platform,
  night: string,
  work: () => Promise<T>,
): Promise<AloneResult<T>> {
  const lock = createShiftLock(config, platform);
  const attempt = await lock.acquire(night, () => undefined);
  if (attempt.kind === 'REFUSED') {
    return attempt;
  }
  try {
    await cleanUpFor(config, platform, lock, attempt.leftovers);
    await lock.forgetContainers();
    return { kind: 'DONE', value: await work() };
  } finally {
    await lock.release();
  }
}

/** The command itself says what is wrong with invalid settings. */
function validConfig(env: Environment): Config | undefined {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof InvalidConfigError) {
      return undefined;
    }
    throw error;
  }
}
