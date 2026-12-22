import {
  DurableRunController,
  DurableRunWorker,
  type AgentSpec,
  type DurableRunRecord,
  type DurableRunStore,
  type OmegaRuntime,
  type RunOutput,
  type TraceSink,
} from '@future-agi/omega-core';

import type { Clock } from '../domain/ports/clock.ts';
import type { AgentName } from './prompts.ts';

/** How long a run may be silent before another process takes it over. A working one reports more often. */
export const RECOVER_STALE_AFTER_MS = 60_000;

/** How long to wait before asking again whether an active run has ended or gone stale. */
const POLL_MS = 1_000;

const ACTIVE: ReadonlySet<string> = new Set(['queued', 'running']);

/** Which step of which task a run is for. Stored with the run, where its tools read it. */
export interface RunStep {
  readonly agent: AgentName;
  readonly taskKey: string;
  readonly attempt: number;
}

export interface DurableRunsOptions {
  readonly runtime: OmegaRuntime;
  readonly store: DurableRunStore;
  readonly trace: TraceSink;
  readonly clock: Clock;
  readonly recoverStaleAfterMs?: number | undefined;
}

/**
 * Runs one step at a time as an Omega durable run, saved after every turn. The store never holds two active
 * runs: after a crash the interrupted one is resumed first, and while another process is working, this one
 * waits.
 */
export class DurableRuns {
  readonly #controller: DurableRunController;
  readonly #worker: DurableRunWorker;
  readonly #store: DurableRunStore;
  readonly #clock: Clock;

  public constructor(options: DurableRunsOptions) {
    const { runtime, store, trace, clock } = options;
    this.#clock = clock;
    this.#store = store;
    this.#controller = new DurableRunController({ runtime, store, trace });
    this.#worker = new DurableRunWorker({
      controller: this.#controller,
      recoverStaleAfterMs: options.recoverStaleAfterMs ?? RECOVER_STALE_AFTER_MS,
    });
  }

  /**
   * The output of this step's run, resumed when a crash cut it short.
   *
   * @throws Error when Omega ended the run without an output.
   */
  public async run(spec: AgentSpec, input: string, step: RunStep): Promise<RunOutput> {
    const metadata = { ...step };
    for (;;) {
      await this.#controller.submitIfAbsent(spec, { input, metadata }, hasActiveRun, { metadata });
      const record = await this.#worker.runOnce();
      if (record === undefined) {
        await this.#clock.wait(POLL_MS);
      } else if (isFor(record, step)) {
        return outputOf(record);
      }
      // Otherwise it was the rest of an earlier step, whose work the ledger already holds.
    }
  }

  /** Cancels what a crash left unfinished of this task, so that nobody takes it up again. */
  public async cancel(taskKey: string, reason: string): Promise<void> {
    const unfinished = (await this.#store.list()).filter(
      ({ status, metadata }) => ACTIVE.has(status) && metadata?.taskKey === taskKey,
    );
    for (const { id } of unfinished) {
      await this.#controller.cancel(id, reason);
    }
  }
}

function hasActiveRun(records: readonly DurableRunRecord[]): boolean {
  return records.some(({ status }) => ACTIVE.has(status));
}

function isFor({ metadata }: DurableRunRecord, step: RunStep): boolean {
  return (
    metadata?.agent === step.agent &&
    metadata.taskKey === step.taskKey &&
    metadata.attempt === step.attempt
  );
}

function outputOf({ status, output, error }: DurableRunRecord): RunOutput {
  if (status !== 'succeeded' || output === undefined) {
    throw new Error(`The run ended ${status}: ${error ?? 'no reason given'}`);
  }
  return output;
}
