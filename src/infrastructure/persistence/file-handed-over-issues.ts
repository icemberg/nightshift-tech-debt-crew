import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import type { FixTaskState } from '../../domain/model/fix-task.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { HandedOverIssues } from '../../domain/ports/handed-over-issues.ts';
import { compareCodeUnits } from '../compare-code-units.ts';
import { parseJson } from '../json/parse-json.ts';
import { systemErrorCode } from '../system-error.ts';
import { writeFileAtomically } from './atomic-file.ts';
import { parseLedger } from './ledger-format.ts';
import { SerialQueue } from './serial-queue.ts';

const recordSchema = z.strictObject({
  version: z.literal(1),
  /** The date of the hand-over by issue key. */
  issues: z.record(z.string(), z.iso.datetime()),
});

/** The folder of a real night. A dry run has another name, and its hand-overs count for nobody else. */
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;

export interface FileHandedOverIssuesOptions {
  readonly path: string;
  /** Where each night has a folder with its `ledger.json`. */
  readonly ledgersFolder: string;
}

/**
 * The HandedOverIssues in one JSON file. As long as there is none, the ledgers of the nights before say what was
 * handed over, so the first night with this file already knows the ones before it.
 */
export class FileHandedOverIssues implements HandedOverIssues {
  readonly #options: FileHandedOverIssuesOptions;
  readonly #clock: Clock;
  readonly #queue = new SerialQueue();

  public constructor(options: FileHandedOverIssuesOptions, clock: Clock) {
    this.#options = options;
    this.#clock = clock;
  }

  public all(): Promise<ReadonlyMap<string, string>> {
    return this.#queue.run(() => this.#load());
  }

  public add(key: string, at: string): Promise<void> {
    return this.#queue.run(async () => {
      const issues = Object.fromEntries([...(await this.#load()), [key, at]]);
      const text = `${JSON.stringify({ version: 1, issues }, null, 2)}\n`;
      await writeFileAtomically(this.#options.path, text, this.#clock);
    });
  }

  async #load(): Promise<ReadonlyMap<string, string>> {
    const { path } = this.#options;
    const text = await textOf(path);
    if (text === undefined) {
      return this.#fromLedgers();
    }
    const parsed = parseJson(text, recordSchema);
    if (!parsed.ok) {
      throw unreadable(path, parsed.problem);
    }
    return new Map(Object.entries(parsed.value.issues));
  }

  async #fromLedgers(): Promise<ReadonlyMap<string, string>> {
    const issues = new Map<string, string>();
    for (const night of await nightsIn(this.#options.ledgersFolder)) {
      const path = join(this.#options.ledgersFolder, night, 'ledger.json');
      for (const { issue, updatedAt } of (await tasksIn(path)).filter(isHandedOver)) {
        issues.set(issue.key, updatedAt);
      }
    }
    return issues;
  }
}

async function tasksIn(path: string): Promise<readonly FixTaskState[]> {
  const text = await textOf(path);
  if (text === undefined) {
    return [];
  }
  const parsed = parseLedger(text);
  if (!parsed.ok) {
    throw unreadable(path, parsed.problem);
  }
  return parsed.value;
}

/** An early ledger does not say why. It then counts, since most hand-overs are because of the fix. */
function isHandedOver({ status, handOverCause = 'fix' }: FixTaskState): boolean {
  return status === 'NEEDS_HUMAN' && handOverCause === 'fix';
}

/** The nights in order, so that the last hand-over of an issue counts. */
async function nightsIn(folder: string): Promise<readonly string[]> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    return (await readdir(folder)).filter((name) => NIGHT.test(name)).sort(compareCodeUnits);
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return [];
    }
    throw unreadable(folder, 'the folder cannot be read', error);
  }
}

async function textOf(path: string): Promise<string | undefined> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    return await readFile(path, 'utf8');
  } catch (error) {
    if (systemErrorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw unreadable(path, 'it cannot be read', error);
  }
}

function unreadable(path: string, problem: string, cause?: unknown): PermanentError {
  const message = `The record of what earlier nights handed to a human is damaged in ${path}: ${problem}. Repair the file or move it away`;
  return new PermanentError('HANDED_OVER_UNREADABLE', message, { cause, context: { path } });
}
