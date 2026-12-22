import type {
  Leftovers,
  LockAttempt,
  RunningShift,
  ShiftLock,
  StopAnswer,
} from '../../../src/domain/ports/shift-lock.ts';

/** What every FakeShiftLock of one pretended machine shares. */
export interface FakeLockState {
  holder?: { readonly night: string; readonly onStopAsked: () => void } | undefined;
  fixerRuns: string[];
  containers: readonly string[];
}

export class FakeShiftLock implements ShiftLock {
  private readonly state: FakeLockState;

  public constructor(state: FakeLockState = { fixerRuns: [], containers: [] }) {
    this.state = state;
  }

  public acquire(night: string, onStopAsked: () => void): Promise<LockAttempt> {
    const { state } = this;
    if (state.holder !== undefined) {
      return Promise.resolve({ kind: 'REFUSED', running: this.shift(state.holder.night) });
    }
    const leftovers: Leftovers = {
      fixerRuns: [...state.fixerRuns],
      containers: state.containers,
    };
    state.holder = { night, onStopAsked };
    state.containers = ['nightshift-tests-x'];
    return Promise.resolve({ kind: 'ACQUIRED', leftovers });
  }

  public running(): Promise<RunningShift | undefined> {
    const { holder } = this.state;
    return Promise.resolve(holder === undefined ? undefined : this.shift(holder.night));
  }

  public askToStop(): Promise<StopAnswer> {
    const { holder } = this.state;
    if (holder === undefined) {
      return Promise.resolve('NOT_RUNNING');
    }
    holder.onStopAsked();
    return Promise.resolve(this.state.holder === undefined ? 'STOPPED' : 'NO_ANSWER');
  }

  public noteFixerRun(marker: string): Promise<void> {
    this.state.fixerRuns.push(marker);
    return Promise.resolve();
  }

  public forgetFixerRun(marker: string): Promise<void> {
    this.state.fixerRuns = this.state.fixerRuns.filter((run) => run !== marker);
    return Promise.resolve();
  }

  public forgetContainers(): Promise<void> {
    this.state.containers = [];
    return Promise.resolve();
  }

  public release(): Promise<void> {
    this.state.holder = undefined;
    return Promise.resolve();
  }

  /** The process that holds the lock is gone, without a release. */
  public crash(): void {
    this.state.holder = undefined;
  }

  private shift(night: string): RunningShift {
    return { night, pid: process.pid, since: '2026-01-01T22:00:00.000Z' };
  }
}
