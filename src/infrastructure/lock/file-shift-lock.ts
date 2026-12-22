import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { PermanentError } from '../../domain/errors.ts';
import type { Clock } from '../../domain/ports/clock.ts';
import type {
  LockAttempt,
  RunningShift,
  ShiftLock,
  StopAnswer,
} from '../../domain/ports/shift-lock.ts';
import { writeFileAtomically } from '../persistence/atomic-file.ts';
import { SerialQueue } from '../persistence/serial-queue.ts';
import { inExclusiveSection } from './exclusive-section.ts';
import { askChannel, LockChannel, newChannelPath, type ChannelAnswer } from './lock-channel.ts';
import {
  namesAShift,
  readLockRecord,
  type LeftoverRecord,
  type LockRecord,
} from './lock-record.ts';

export interface FileShiftLockOptions {
  /** The lock file. A file beside it, `<path>.guard`, only serves to take the lock one at a time. */
  readonly path: string;
  /** The names of the containers a shift may leave behind. */
  readonly containers: readonly string[];
  readonly clock: Clock;
  /** How long `askToStop` waits for the shift to let go. Real time, as processes take it. */
  readonly stopWithinMs?: number;
}

const STOP_WITHIN_MS = 2 * 60_000;
const LOOK_EVERY_MS = 200;

/** Only this user may read it: it holds the token. */
const PRIVATE = 0o600;

/**
 * The ShiftLock in one JSON file. The file alone proves nothing, since a crash leaves it behind and Windows and
 * Linux give the pid in it to another program. A shift runs when somebody answers on its channel with the
 * token of the file.
 */
export class FileShiftLock implements ShiftLock {
  readonly #options: FileShiftLockOptions;
  readonly #queue = new SerialQueue();
  #held: { readonly record: LockRecord; readonly channel: LockChannel } | undefined;

  public constructor(options: FileShiftLockOptions) {
    this.#options = options;
  }

  public async acquire(night: string, onStopAsked: () => void): Promise<LockAttempt> {
    const token = randomBytes(32).toString('hex');
    const path = newChannelPath();
    // Before the file names it, so that nobody ever finds the lock of a living shift without an answer.
    const channel = await LockChannel.open(path, token, onStopAsked);
    const mine = { version: 1, pid: process.pid, token, channel: path, night } as const;
    let attempt: LockAttempt | undefined;
    try {
      attempt = await inExclusiveSection(`${this.#options.path}.guard`, () =>
        this.#take(mine, channel),
      );
      return attempt;
    } finally {
      if (attempt?.kind !== 'ACQUIRED') {
        await channel.close();
      }
    }
  }

  public async running(): Promise<RunningShift | undefined> {
    const record = await readLockRecord(this.#options.path);
    return namesAShift(record) && (await ask(record, 'ping')) !== 'GONE'
      ? shiftOf(record)
      : undefined;
  }

  public async askToStop(): Promise<StopAnswer> {
    const record = await readLockRecord(this.#options.path);
    if (!namesAShift(record) || (await ask(record, 'stop')) === 'GONE') {
      return 'NOT_RUNNING';
    }
    const deadline = performance.now() + (this.#options.stopWithinMs ?? STOP_WITHIN_MS);
    while (performance.now() < deadline) {
      if ((await ask(record, 'ping')) === 'GONE') {
        return 'STOPPED';
      }
      await delay(LOOK_EVERY_MS);
    }
    return 'NO_ANSWER';
  }

  public noteFixerRun(marker: string): Promise<void> {
    return this.#update((runs) => [...runs, marker]);
  }

  public forgetFixerRun(marker: string): Promise<void> {
    return this.#update((runs) => runs.filter((run) => run !== marker));
  }

  public forgetContainers(): Promise<void> {
    return this.#queue.run(async () => {
      if (this.#held !== undefined) {
        await this.#change({ ...this.#held.record, containers: [] }, this.#held.channel);
      }
    });
  }

  public release(): Promise<void> {
    return this.#queue.run(async () => {
      const held = this.#held;
      if (held === undefined) {
        return;
      }
      this.#held = undefined;
      try {
        const written = await readLockRecord(this.#options.path).catch(() => undefined);
        if (namesAShift(written) && written.token === held.record.token) {
          await this.#letGo(held.record);
        }
      } finally {
        // Last: once nobody answers, `askToStop` in another process says that this shift is gone.
        await held.channel.close();
      }
    });
  }

  /** What is still noted may still run, so the next one that takes the lock must end it first. */
  async #letGo({ version, fixerRuns, containers }: LockRecord): Promise<void> {
    if (fixerRuns.length + containers.length === 0) {
      await rm(this.#options.path, { force: true, maxRetries: 3 });
    } else {
      await this.#write({ version, fixerRuns, containers });
    }
  }

  /** Runs one at a time over all processes, so the lock found dead here is still the one replaced here. */
  async #take(
    mine: Omit<LockRecord, 'since' | 'fixerRuns' | 'containers'>,
    channel: LockChannel,
  ): Promise<LockAttempt> {
    const { path, containers, clock } = this.#options;
    const old = await readLockRecord(path);
    if (namesAShift(old) && (await ask(old, 'ping')) !== 'GONE') {
      return { kind: 'REFUSED', running: shiftOf(old) };
    }
    // All of it stays noted until it is forgotten: this shift may end before it has cleaned up.
    const { fixerRuns, containers: left } = old ?? { fixerRuns: [], containers: [] };
    const noted = { fixerRuns, containers: [...new Set([...left, ...containers])] };
    await this.#change({ ...mine, since: clock.now().toISOString(), ...noted }, channel);
    if (namesAShift(old) && process.platform !== 'win32') {
      await rm(old.channel, { force: true });
    }
    return { kind: 'ACQUIRED', leftovers: { fixerRuns, containers: left } };
  }

  #update(change: (runs: readonly string[]) => readonly string[]): Promise<void> {
    return this.#queue.run(async () => {
      if (this.#held === undefined) {
        throw new PermanentError(
          'SHIFT_LOCK_NOT_HELD',
          'Take the lock before a run is noted in it',
        );
      }
      const { record, channel } = this.#held;
      await this.#change({ ...record, fixerRuns: change(record.fixerRuns) }, channel);
    });
  }

  async #change(record: LockRecord, channel: LockChannel): Promise<void> {
    await this.#write(record);
    this.#held = { record, channel };
  }

  #write(record: LockRecord | LeftoverRecord): Promise<void> {
    const { path, clock } = this.#options;
    return writeFileAtomically(path, `${JSON.stringify(record)}\n`, clock, PRIVATE);
  }
}

function ask({ channel, token }: LockRecord, what: 'ping' | 'stop'): Promise<ChannelAnswer> {
  return askChannel(channel, { token, ask: what });
}

function shiftOf({ night, pid, since }: LockRecord): RunningShift {
  return Object.freeze({ night, pid, since });
}
