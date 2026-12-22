import { readFile, rm } from 'node:fs/promises';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { isOutsideRepo } from '../../domain/policies/repo-path.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import { parseJson } from '../json/parse-json.ts';
import { writeFileAtomically } from '../persistence/atomic-file.ts';
import { systemErrorCode } from '../system-error.ts';
import { restoreGitSettings, type GitSettings } from './git-settings.ts';

const noteSchema = z.strictObject({
  version: z.literal(1),
  /** The content of each file in base64, by its path in the repository. */
  files: z.record(
    z.string().refine((path) => !isOutsideRepo(path)),
    z.base64(),
  ),
});

/** Linux says ENOTDIR when a part of the path is a file, where Windows says ENOENT. */
const NO_FILE_CODES: ReadonlySet<string | undefined> = new Set(['ENOENT', 'ENOTDIR']);

/**
 * What git's settings were before the fixer ran, outside the repository it works in. A crash while it works
 * would else leave settings of the fixer's behind, and the next git command would run what they name.
 */
export class GitSettingsNote {
  readonly #path: string;
  readonly #repoPath: string;
  readonly #clock: Clock;

  public constructor(path: string, repoPath: string, clock: Clock) {
    this.#path = path;
    this.#repoPath = repoPath;
    this.#clock = clock;
  }

  public async save(settings: GitSettings): Promise<void> {
    const files = Object.fromEntries(
      [...settings].map(([path, content]) => [path, content.toString('base64')]),
    );
    await writeFileAtomically(this.#path, JSON.stringify({ version: 1, files }), this.#clock);
  }

  public async clear(): Promise<void> {
    await rm(this.#path, { force: true, maxRetries: 3 });
  }

  /** True when a run of the fixer began and nobody has put the settings back since. */
  public async exists(): Promise<boolean> {
    return (await this.#read()) !== undefined;
  }

  /**
   * Puts back what is noted, which runs no git, and returns the paths that had changed.
   *
   * @throws PermanentError GIT_SETTINGS_NOTE_INVALID when the note cannot be read or understood.
   */
  public async restore(): Promise<readonly string[]> {
    const text = await this.#read();
    if (text === undefined) {
      return [];
    }
    const parsed = parseJson(text, noteSchema);
    if (!parsed.ok) {
      throw this.#invalid(parsed.problem);
    }
    const entries = Object.entries(parsed.value.files);
    const settings = new Map(
      entries.map(([path, content]) => [path, Buffer.from(content, 'base64')]),
    );
    const changed = await restoreGitSettings(this.#repoPath, settings);
    await this.clear();
    return changed;
  }

  async #read(): Promise<string | undefined> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
      return await readFile(this.#path, 'utf8');
    } catch (error) {
      if (NO_FILE_CODES.has(systemErrorCode(error))) {
        return undefined;
      }
      throw this.#invalid('it cannot be read', error);
    }
  }

  #invalid(problem: string, cause?: unknown): PermanentError {
    const message = `The note of git's settings ${this.#path} is no use: ${problem}. Check .git/config and .git/info of ${this.#repoPath} yourself, then delete the note`;
    return new PermanentError('GIT_SETTINGS_NOTE_INVALID', message, { cause });
  }
}
