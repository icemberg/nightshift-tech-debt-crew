import { appendFile, mkdir, readFile, stat, truncate } from 'node:fs/promises';
import { dirname } from 'node:path';

import { systemErrorCode } from '../system-error.ts';

const NEWLINE = 0x0a;

/** The whole lines of a JSON Lines file, and the text after the last newline. */
export interface JsonLines {
  readonly lines: readonly string[];
  /** What a crash in the middle of a write left behind; empty in a healthy file. */
  readonly unfinished: string;
  /** The size of the file it was read from, in bytes. */
  readonly size: number;
}

/** A JSON Lines file: whole lines are only ever added, and only an unfinished last one is cut. */
export class JsonlFile {
  readonly #path: string;

  public constructor(path: string) {
    this.#path = path;
  }

  /** Adds text and flushes it to disk, creating the file and its folder when needed. */
  public async append(text: string): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    await mkdir(dirname(this.#path), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    await appendFile(this.#path, text, { encoding: 'utf8', flush: true });
  }

  public async read(): Promise<JsonLines> {
    const bytes = await this.#bytes();
    const end = endOfLastLine(bytes);
    const whole = bytes.subarray(0, end).toString('utf8');
    return {
      lines: whole === '' ? [] : whole.slice(0, -1).split('\n'),
      unfinished: bytes.subarray(end).toString('utf8'),
      size: bytes.length,
    };
  }

  /** The size in bytes; 0 for a file that does not exist. */
  public async size(): Promise<number> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
      return (await stat(this.#path)).size;
    } catch (error) {
      if (systemErrorCode(error) === 'ENOENT') {
        return 0;
      }
      throw error;
    }
  }

  /** Cuts the file back to its last whole line. */
  public async dropUnfinished(): Promise<void> {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    await truncate(this.#path, endOfLastLine(await this.#bytes()));
  }

  async #bytes(): Promise<Buffer> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
      return await readFile(this.#path);
    } catch (error) {
      if (systemErrorCode(error) === 'ENOENT') {
        return Buffer.alloc(0);
      }
      throw error;
    }
  }
}

function endOfLastLine(bytes: Buffer): number {
  return bytes.lastIndexOf(NEWLINE) + 1;
}
