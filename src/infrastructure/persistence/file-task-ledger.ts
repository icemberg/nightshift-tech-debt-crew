import { readFile } from 'node:fs/promises';

import { PermanentError } from '../../domain/errors.ts';
import type { FixTaskState } from '../../domain/model/fix-task.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import { systemErrorCode } from '../system-error.ts';
import { writeFileAtomically } from './atomic-file.ts';
import { formatLedger, parseLedger } from './ledger-format.ts';
import { SerialQueue } from './serial-queue.ts';

/**
 * The TaskLedger in one JSON file. Only a file that does not exist counts as an empty ledger; a file
 * it cannot read or understand stops every call, `save` included, so it is never overwritten.
 *
 * Throws PermanentError LEDGER_UNREADABLE, LEDGER_CORRUPT or LEDGER_WRITE_FAILED. Calls run one at a
 * time, in order, so saves made together never lose one another.
 */
export class FileTaskLedger implements TaskLedger {
  readonly #path: string;
  readonly #clock: Clock;
  readonly #queue = new SerialQueue();

  public constructor(path: string, clock: Clock) {
    this.#path = path;
    this.#clock = clock;
  }

  public async get(key: string): Promise<FixTaskState | undefined> {
    return (await this.all()).find((task) => task.issue.key === key);
  }

  public all(): Promise<readonly FixTaskState[]> {
    return this.#queue.run(() => this.#load());
  }

  public save(task: FixTaskState): Promise<void> {
    return this.#queue.run(async () => {
      await this.#write(withTask(await this.#load(), task));
    });
  }

  async #load(): Promise<readonly FixTaskState[]> {
    const text = await this.#read();
    if (text === undefined) {
      return [];
    }
    const parsed = parseLedger(text);
    if (!parsed.ok) {
      const message = `The task ledger ${this.#path} is corrupt: ${parsed.problem}. Repair it or move it away before the next shift.`;
      throw new PermanentError('LEDGER_CORRUPT', message, { context: { path: this.#path } });
    }
    return parsed.value;
  }

  async #read(): Promise<string | undefined> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
      return await readFile(this.#path, 'utf8');
    } catch (error) {
      if (systemErrorCode(error) === 'ENOENT') {
        return undefined;
      }
      throw this.#failure('LEDGER_UNREADABLE', 'cannot be read', error);
    }
  }

  async #write(tasks: readonly FixTaskState[]): Promise<void> {
    const text = formatLedger(tasks);
    const readBack = parseLedger(text);
    if (!readBack.ok) {
      throw this.#failure('LEDGER_WRITE_FAILED', `would become corrupt: ${readBack.problem}`);
    }
    try {
      await writeFileAtomically(this.#path, text, this.#clock);
    } catch (error) {
      throw this.#failure('LEDGER_WRITE_FAILED', 'cannot be written; the old one is intact', error);
    }
  }

  #failure(code: string, problem: string, cause?: unknown): PermanentError {
    return new PermanentError(code, `The task ledger ${this.#path} ${problem}`, {
      cause,
      context: { path: this.#path },
    });
  }
}

/** Replaces the task with the same key where it stands, or adds it at the end. */
function withTask(tasks: readonly FixTaskState[], task: FixTaskState): readonly FixTaskState[] {
  const isKnown = tasks.some((known) => known.issue.key === task.issue.key);
  return isKnown
    ? tasks.map((known) => (known.issue.key === task.issue.key ? task : known))
    : [...tasks, task];
}
