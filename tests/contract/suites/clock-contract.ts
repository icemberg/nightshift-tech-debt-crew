import { describe, expect, it } from 'vitest';

import type { Clock } from '../../../src/domain/ports/clock.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

export function clockContract(name: string, create: () => Promise<ContractSubject<Clock>>): void {
  describe(`${name} meets the Clock contract`, () => {
    const subject = subjectPerTest(create);

    it('never goes backwards', () => {
      const { port } = subject();

      const first = port.now().getTime();

      expect(port.now().getTime()).toBeGreaterThanOrEqual(first);
    });

    it('is not moved by changing a Date it returned', () => {
      const { port } = subject();
      const before = port.now().getTime();

      port.now().setTime(0);

      expect(port.now().getTime()).toBeGreaterThanOrEqual(before);
    });

    it('moves on by at least the time it waits', async () => {
      const { port } = subject();
      const before = port.now().getTime();

      await port.wait(20);

      expect(port.now().getTime() - before).toBeGreaterThanOrEqual(20);
    });
  });
}
