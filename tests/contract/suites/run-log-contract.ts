import { describe, expect, it } from 'vitest';

import type { Clock } from '../../../src/domain/ports/clock.ts';
import type { RunLog } from '../../../src/domain/ports/run-log.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

export function runLogContract(
  name: string,
  create: (clock: Clock) => Promise<ContractSubject<RunLog>>,
): void {
  describe(`${name} meets the RunLog contract`, () => {
    const subject = subjectPerTest(async () => {
      const clock = new FixedClock();
      return { ...(await create(clock)), driver: clock };
    });

    it('starts empty', async () => {
      expect(await subject().port.readAll()).toEqual([]);
    });

    it('returns events in the order they were appended, stamped by the clock', async () => {
      const { port, driver: clock } = subject();
      const start = clock.now().toISOString();
      await port.append({ level: 'info', event: 'shift.started', data: {} });
      clock.advance(1_000);
      await port.append({ level: 'warn', event: 'shift.resumed', data: { gapMs: 60_000 } });

      expect(await port.readAll()).toEqual([
        { ts: start, level: 'info', event: 'shift.started', data: {} },
        {
          ts: clock.now().toISOString(),
          level: 'warn',
          event: 'shift.resumed',
          data: { gapMs: 60_000 },
        },
      ]);
    });

    it('keeps the task key and structured data', async () => {
      const { port } = subject();
      const data = { attempt: 1, files: ['src/main/java/App.java'] };

      await port.append({ level: 'info', event: 'fix.started', taskKey: 'AX-1', data });

      expect(await port.readAll()).toMatchObject([{ event: 'fix.started', taskKey: 'AX-1', data }]);
    });
  });
}
