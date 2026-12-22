import { setImmediate as nextTurn } from 'node:timers/promises';

import type { StopSignal } from '../infrastructure/process/process-runner.ts';

/** Who asked for a stop. */
export type StopCause = 'ctrl_c' | 'stop_command';

/** What a running shift does around a stop that a person asked for. */
export interface StoppableWork {
  /** Before anything is stopped: notes that this is no crash. */
  stopped(by: StopCause): Promise<void>;
  /** After everything is stopped. */
  release(): Promise<void>;
}

/** The exit codes a shell gives these signals; a stop command has reached what it asked for. */
const EXIT_CODES: ReadonlyMap<StopCause | 'terminated', number> = new Map([
  ['ctrl_c', 130],
  ['stop_command', 0],
  ['terminated', 143],
]);

/**
 * The one way to end the crew early. A stop that a person asks for, by Ctrl+C or by the stop command, is noted, so
 * nothing starts the shift again by itself. When the system ends the process, that counts as a crash: nothing is
 * noted, and `resume` goes on later.
 */
export class ShutDown {
  readonly #stopAll: (signal: StopSignal) => Promise<void>;
  readonly #exit: (code: number) => void;
  #work: StoppableWork | undefined;
  #isStopping = false;

  public constructor(stopAll: (signal: StopSignal) => Promise<void>, exit: (code: number) => void) {
    this.#stopAll = stopAll;
    this.#exit = exit;
  }

  /** Says what a stop has to do while this work runs. Returns how to say that it has ended. */
  public during(work: StoppableWork): () => void {
    this.#work = work;
    return () => {
      this.#work = undefined;
    };
  }

  public async stop(by: StopCause): Promise<void> {
    await this.#end('SIGINT', by, this.#work);
  }

  public async terminate(): Promise<void> {
    await this.#end('SIGTERM', 'terminated');
  }

  async #end(
    signal: StopSignal,
    cause: StopCause | 'terminated',
    work?: StoppableWork,
  ): Promise<void> {
    if (this.#isStopping) {
      return;
    }
    this.#isStopping = true;
    // Someone wants the crew to stop, so a log or a lock that cannot be written must not keep it going. Then
    // the stop looks like a crash, which is the safe reading: at worst `resume` goes on.
    if (work !== undefined && cause !== 'terminated') {
      await Promise.allSettled([work.stopped(cause)]);
    }
    await this.#stopAll(signal);
    // The work hears of it at the same moment. It notes which runs have ended before the lock is released.
    await nextTurn();
    await Promise.allSettled([work?.release()]);
    this.#exit(EXIT_CODES.get(cause) ?? 1);
  }
}

/** Tools run in process groups of their own, so Ctrl+C would end only this process and leave them behind. */
export function listenForSignals(shutDown: ShutDown): void {
  process.on('SIGINT', () => {
    void shutDown.stop('ctrl_c');
  });
  process.on('SIGTERM', () => {
    void shutDown.terminate();
  });
}
