import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type { RunEvent, RunEventInput, RunLevel, RunLog } from '../../domain/ports/run-log.ts';
import { parseJson } from '../json/parse-json.ts';
import { SerialQueue } from '../persistence/serial-queue.ts';
import { JsonlFile } from './jsonl-file.ts';
import { toLogValue } from './log-value.ts';
import { SecretRedactor } from './secret-redactor.ts';

export interface JsonlRunLogOptions {
  /** `runs/<date>/events.jsonl`. */
  readonly path: string;
  readonly clock: Clock;
  /** Every secret the crew holds; none of them is ever written. */
  readonly secrets: readonly string[];
}

/** Logged when an unfinished last line, left by a crash, was removed. */
const REPAIRED_EVENT = 'log.repaired';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const satisfies readonly RunLevel[];

const eventSchema = z.strictObject({
  ts: z.iso.datetime(),
  level: z.enum(LEVELS),
  event: z.string().min(1),
  taskKey: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
});

/**
 * The RunLog as one JSON object per line, with every secret redacted before it is written.
 *
 * A crash can leave an unfinished last line: reading skips it, and the next append completes it when
 * it is whole JSON or removes it. Any other bad line is PermanentError RUN_LOG_CORRUPT, because the
 * night's spend is counted from this log. Also throws RUN_LOG_UNREADABLE and RUN_LOG_WRITE_FAILED.
 */
export class JsonlRunLog implements RunLog {
  readonly #path: string;
  readonly #file: JsonlFile;
  readonly #clock: Clock;
  readonly #redactor: SecretRedactor;
  readonly #queue = new SerialQueue();
  /** False until the last line is known to be whole: at the start, and after a failed write. */
  #endsCleanly = false;
  /** The parsed events, and the size of the file that holds exactly them. */
  #known: { readonly size: number; readonly events: readonly RunEvent[] } | undefined;

  public constructor(options: JsonlRunLogOptions) {
    this.#path = options.path;
    this.#file = new JsonlFile(options.path);
    this.#clock = options.clock;
    this.#redactor = new SecretRedactor(options.secrets);
  }

  public append(event: RunEventInput): Promise<void> {
    // Built now, not when its turn comes: the caller may change `data` afterwards.
    const line = this.#lineFor(event);
    return this.#queue.run(async () => {
      const repair = this.#endsCleanly ? '' : await this.#repair();
      await this.#write(`${repair}${line}`);
      this.#remember(repair, line);
    });
  }

  public readAll(): Promise<readonly RunEvent[]> {
    return this.#queue.run(async () => {
      if (this.#known !== undefined && this.#known.size === (await this.#sizeNow())) {
        return this.#known.events;
      }
      const { lines, unfinished, size } = await this.#attemptRead(() => this.#file.read());
      const whole = isJson(unfinished) ? [...lines, unfinished] : lines;
      const events = whole.map((line, index) => this.#parse(line, index + 1));
      this.#known = { size, events };
      return events;
    });
  }

  /**
   * Adds an event of its own to what is known. The size then only fits when nobody else wrote in between, so
   * the next read notices the events of another process.
   */
  #remember(repair: string, line: string): void {
    if (this.#known === undefined || repair !== '') {
      this.#known = undefined;
      return;
    }
    const { size, events } = this.#known;
    const event = this.#parse(line, events.length + 1);
    this.#known = { size: size + Buffer.byteLength(line), events: [...events, event] };
  }

  #lineFor(event: RunEventInput): string {
    const { level, event: name, taskKey, data } = event;
    const entry = { level, event: name, taskKey, data };
    const safe = toLogValue(entry, this.#redactor) as Readonly<Record<string, unknown>>;
    return `${JSON.stringify({ ts: this.#clock.now().toISOString(), ...safe })}\n`;
  }

  /** Deals with an unfinished last line; returns what must be written before the next event. */
  async #repair(): Promise<string> {
    const { unfinished } = await this.#attemptRead(() => this.#file.read());
    if (unfinished === '') {
      return '';
    }
    if (isJson(unfinished)) {
      return '\n';
    }
    await this.#attemptWrite(() => this.#file.dropUnfinished());
    const data = { droppedChars: unfinished.length };
    return this.#lineFor({ level: 'warn', event: REPAIRED_EVENT, data });
  }

  async #write(text: string): Promise<void> {
    this.#endsCleanly = false;
    await this.#attemptWrite(() => this.#file.append(text));
    this.#endsCleanly = true;
  }

  async #attemptWrite(write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (error) {
      throw this.#failure('RUN_LOG_WRITE_FAILED', 'cannot be written', error);
    }
  }

  #sizeNow(): Promise<number> {
    return this.#attemptRead(() => this.#file.size());
  }

  async #attemptRead<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      throw this.#failure('RUN_LOG_UNREADABLE', 'cannot be read', error);
    }
  }

  #parse(line: string, lineNumber: number): RunEvent {
    const parsed = parseJson(line, eventSchema);
    if (!parsed.ok) {
      throw this.#failure(
        'RUN_LOG_CORRUPT',
        `is corrupt at line ${String(lineNumber)}: ${parsed.problem}`,
      );
    }
    return parsed.value;
  }

  #failure(code: string, problem: string, cause?: unknown): PermanentError {
    return new PermanentError(code, `The run log ${this.#path} ${problem}`, {
      cause,
      context: { path: this.#path },
    });
  }
}

function isJson(text: string): boolean {
  return parseJson(text, z.unknown()).ok;
}
