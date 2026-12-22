import { describe, expect, it } from 'vitest';

import type { ShiftLock } from '../../../src/domain/ports/shift-lock.ts';
import { subjectPerTest, type ContractOptions, type ContractSubject } from './contract.ts';

export interface ShiftLockDriver {
  /** The lock as another process on this machine sees it. */
  another(): ShiftLock;
  /** Ends the process that holds the lock, which gets no time to release it. */
  crash(): Promise<void>;
}

const NIGHT = '2026-01-01';
const NOTHING = { fixerRuns: [], containers: [] };

function ignoreStop(): void {
  // This holder does not stop when it is asked to.
}

export function shiftLockContract(
  name: string,
  create: () => Promise<ContractSubject<ShiftLock, ShiftLockDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the ShiftLock contract`, options, () => {
    const subject = subjectPerTest(create);

    it('goes to one shift at a time, and says which one has it', async () => {
      const { port, driver } = subject();

      const first = await port.acquire(NIGHT, ignoreStop);
      const second = await driver.another().acquire('2026-01-02', ignoreStop);

      expect(first).toEqual({ kind: 'ACQUIRED', leftovers: NOTHING });
      expect(second).toMatchObject({ kind: 'REFUSED', running: { night: NIGHT } });
      expect(await driver.another().running()).toMatchObject({ night: NIGHT, pid: process.pid });
      await port.release();
    });

    it('is free after a release, however often, with nothing left behind', async () => {
      const { port, driver } = subject();
      await port.acquire(NIGHT, ignoreStop);
      await port.noteFixerRun('nightshift-abc123');
      await port.forgetFixerRun('nightshift-abc123');
      await port.forgetContainers();
      await port.release();
      await port.release();

      expect(await port.running()).toBeUndefined();
      const next = driver.another();
      expect(await next.acquire(NIGHT, ignoreStop)).toEqual({
        kind: 'ACQUIRED',
        leftovers: NOTHING,
      });
      await next.release();
    });

    it('is free after a release that leaves something running, and tells the next one', async () => {
      const { port, driver } = subject();
      await port.acquire(NIGHT, ignoreStop);
      await port.noteFixerRun('nightshift-abc123');
      await port.release();
      const next = driver.another();

      expect(await next.running()).toBeUndefined();
      expect(await next.askToStop()).toBe('NOT_RUNNING');
      expect(await next.acquire(NIGHT, ignoreStop)).toEqual({
        kind: 'ACQUIRED',
        leftovers: { fixerRuns: ['nightshift-abc123'], containers: ['nightshift-tests-x'] },
      });
      await next.release();
    });

    it('is free after a crash, and tells what that shift left running', async () => {
      const { port, driver } = subject();
      await port.acquire(NIGHT, ignoreStop);
      await port.noteFixerRun('nightshift-abc123');
      await port.noteFixerRun('nightshift-def456');
      await port.forgetFixerRun('nightshift-abc123');
      await driver.crash();
      const next = driver.another();

      expect(await next.running()).toBeUndefined();
      expect(await next.acquire(NIGHT, ignoreStop)).toEqual({
        kind: 'ACQUIRED',
        leftovers: { fixerRuns: ['nightshift-def456'], containers: ['nightshift-tests-x'] },
      });
      await next.release();
    });

    it('keeps what was left running until it is forgotten, over a second crash too', async () => {
      const { port, driver } = subject();
      await port.acquire(NIGHT, ignoreStop);
      await port.noteFixerRun('nightshift-abc123');
      await driver.crash();
      await port.acquire(NIGHT, ignoreStop);
      await driver.crash();

      expect(await port.acquire(NIGHT, ignoreStop)).toMatchObject({
        leftovers: { fixerRuns: ['nightshift-abc123'] },
      });
      await port.release();
    });

    describe('askToStop', () => {
      it('answers NOT_RUNNING when no shift runs, also after a crash', async () => {
        const { port, driver } = subject();
        expect(await port.askToStop()).toBe('NOT_RUNNING');

        await port.acquire(NIGHT, ignoreStop);
        await driver.crash();

        expect(await driver.another().askToStop()).toBe('NOT_RUNNING');
      });

      it('asks the shift that runs, and answers STOPPED once it has let go', async () => {
        const { port, driver } = subject();
        const asked: string[] = [];
        await port.acquire(NIGHT, () => {
          asked.push('stop');
          void port.release();
        });

        expect(await driver.another().askToStop()).toBe('STOPPED');
        expect(asked).toEqual(['stop']);
        expect(await port.running()).toBeUndefined();
      });

      it('answers NO_ANSWER when the shift does not let go in time', async () => {
        const { port, driver } = subject();
        await port.acquire(NIGHT, ignoreStop);

        expect(await driver.another().askToStop()).toBe('NO_ANSWER');
        await port.release();
      });
    });
  });
}
