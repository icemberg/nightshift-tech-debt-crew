import type { ScoutIssues } from '../application/use-cases/scout-issues.ts';
import { TransientError } from '../domain/errors.ts';
import {
  lastScoutRound,
  SCOUT_SELECTED_EVENT,
  SCOUT_STARTED_EVENT,
} from '../domain/policies/scout-round.ts';
import { crashesDuring, MAX_RESUMES } from '../domain/policies/shift-history.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { TaskLedger } from '../domain/ports/task-ledger.ts';
import type { AgentCall, AgentEnding } from './agent-runner.ts';
import type { CandidateBoard } from './candidate-board.ts';
import { SCOUT_INPUT } from './inputs.ts';
import { stopsTheShift } from './shift-stop.ts';

export interface ScoutRoundsParts {
  readonly clock: Clock;
  readonly ledger: TaskLedger;
  readonly runLog: RunLog;
  readonly board: CandidateBoard;
  readonly scout: AgentCall;
  /** What code does when the Scout does not do its work. */
  readonly scoutIssues: ScoutIssues;
}

export interface ScoutRoundsOptions {
  readonly intervalMinutes: number;
  /** Called when the candidates were listed, so SonarQube and the code host could be reached. */
  readonly onListed: () => void;
}

/**
 * The Scout's rounds of one night (ARCHITECTURE.md §8), at least an interval apart from start to start. The
 * run log says when the last one started and whether it finished, so a restart neither brings the next one
 * forward nor gives an unfinished one new room. The use cases enforce how much a round may queue.
 */
export class ScoutRounds {
  readonly #parts: ScoutRoundsParts;
  readonly #options: ScoutRoundsOptions;
  /** Undefined until this process has looked at the log. */
  #nextAt: number | undefined;
  /** Only the first round of a process can be one that a crash cut short. */
  #mayResume = true;

  public constructor(parts: ScoutRoundsParts, options: ScoutRoundsOptions) {
    this.#parts = parts;
    this.#options = options;
  }

  /** How long until the next round may run; zero or less when it may run now. */
  public async waitMs(): Promise<number> {
    this.#nextAt ??= await this.#firstRoundAt();
    return this.#nextAt - this.#now();
  }

  /**
   * Runs a new round, or the rest of one that was cut short: by a crash, or by the failure after which the
   * shift runs this step again.
   */
  public async run(isAgain = false): Promise<void> {
    const intervalMs = this.#options.intervalMinutes * 60_000;
    // Holds when the round fails: then the next try is an interval away, also for a round resumed late.
    this.#nextAt = this.#now() + intervalMs;
    const startedAt = await this.#begin(isAgain);
    await this.#scout(isAgain);
    this.#nextAt = startedAt + intervalMs;
  }

  async #firstRoundAt(): Promise<number> {
    const last = lastScoutRound(await this.#parts.runLog.readAll());
    return last?.isFinished === true
      ? last.startedAt + this.#options.intervalMinutes * 60_000
      : this.#now();
  }

  /** Returns when the round started. */
  async #begin(isAgain: boolean): Promise<number> {
    const { ledger, runLog } = this.#parts;
    const mayResume = this.#mayResume || isAgain;
    const last = mayResume ? lastScoutRound(await runLog.readAll()) : undefined;
    this.#mayResume = false;
    if (last?.isFinished === false) {
      return last.startedAt;
    }
    const startedAt = this.#now();
    const tasksBefore = (await ledger.all()).length;
    await this.#log(SCOUT_STARTED_EVENT, { tasksBefore });
    return startedAt;
  }

  /** The Scout chooses among the candidates. When it queues none of them, code queues them all. */
  async #scout(isAgain: boolean): Promise<void> {
    const { board, ledger, scoutIssues } = this.#parts;
    const { candidates, ...counts } = await board.refresh();
    this.#options.onListed();
    if (candidates.length === 0) {
      await this.#log(SCOUT_SELECTED_EVENT, { queued: [], ...counts });
      return;
    }
    const before = (await ledger.all()).length;
    const ending = await this.#ask(isAgain);
    const queued = (await ledger.all()).slice(before).map(({ issue }) => issue.key);
    if (queued.length > 0) {
      await this.#log(SCOUT_SELECTED_EVENT, { queued, ...counts });
      return;
    }
    if (ending.kind === 'blocked') {
      return;
    }
    const error = ending.kind === 'failed' ? ending.error : undefined;
    await this.#log('scout.fallback', { ending: ending.kind, error }, 'warn');
    await scoutIssues.execute();
  }

  /**
   * Asks the Scout. A model that fails for a reason that may pass gets a second chance first. A round that
   * crashes keep cutting short does without the Scout, which may be what brings the crew down.
   */
  async #ask(isAgain: boolean): Promise<AgentEnding<unknown> | { readonly kind: 'cut_short' }> {
    const { scout, runLog } = this.#parts;
    if (crashesDuring(await runLog.readAll()) > MAX_RESUMES) {
      return { kind: 'cut_short' };
    }
    const ending = await scout(SCOUT_INPUT);
    if (ending.kind === 'failed') {
      const mayPass = ending.error instanceof TransientError && !isAgain;
      if (ending.source === 'tool' || mayPass || stopsTheShift(ending.error)) {
        throw ending.error;
      }
    }
    return ending;
  }

  #now(): number {
    return this.#parts.clock.now().getTime();
  }

  async #log(
    event: string,
    data: Readonly<Record<string, unknown>>,
    level: 'info' | 'warn' = 'info',
  ): Promise<void> {
    await this.#parts.runLog.append({ level, event, data });
  }
}
