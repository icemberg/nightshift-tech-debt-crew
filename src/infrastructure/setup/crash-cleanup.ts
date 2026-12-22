import type { Leftovers, ShiftLock } from '../../domain/ports/shift-lock.ts';
import { DockerCli } from '../build/docker-cli.ts';
import type { GitSettingsNote } from '../git/git-settings-note.ts';
import { endLeftoverRun } from '../process/leftover-runs.ts';
import type { CommandRunner } from '../process/process-runner.ts';

export interface CrashCleanupParts {
  readonly runner: CommandRunner;
  readonly note: GitSettingsNote;
  readonly lock: Pick<ShiftLock, 'forgetFixerRun'>;
}

export interface CleanedUp {
  /** The markers of the runs that still went on. */
  readonly fixerRuns: readonly string[];
  /** The files with git's settings that had changed. */
  readonly gitSettings: readonly string[];
}

/**
 * Ends what a shift that crashed left running, then puts git's settings back. In this order, since a fixer that
 * still runs could change them again; and before any git command, since git runs what its settings name.
 */
export async function cleanUpAfterCrash(
  { runner, note, lock }: CrashCleanupParts,
  leftovers: Leftovers,
): Promise<CleanedUp> {
  const fixerRuns: string[] = [];
  for (const marker of leftovers.fixerRuns) {
    if (await endLeftoverRun(runner, marker)) {
      fixerRuns.push(marker);
    }
    await lock.forgetFixerRun(marker);
  }
  const docker = new DockerCli(runner);
  for (const container of leftovers.containers) {
    await docker.remove(container);
  }
  return Object.freeze({ fixerRuns, gitSettings: await note.restore() });
}
