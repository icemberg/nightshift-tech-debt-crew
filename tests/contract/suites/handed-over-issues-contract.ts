import { describe, expect, it } from 'vitest';

import type { HandedOverIssues } from '../../../src/domain/ports/handed-over-issues.ts';
import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

const FIRST = '2026-01-01T22:00:00.000Z';
const LATER = '2026-01-02T22:00:00.000Z';

export function handedOverIssuesContract(
  name: string,
  create: () => Promise<ContractSubject<HandedOverIssues>>,
): void {
  describe(`${name} meets the HandedOverIssues contract`, () => {
    const subject = subjectPerTest(create);

    it('is empty before the first hand-over', async () => {
      expect(await subject().port.all()).toEqual(new Map());
    });

    it('says when each issue was handed over, the last time counting', async () => {
      const { port } = subject();
      await port.add('AX-1', FIRST);
      await port.add('AX-2', FIRST);
      await port.add('AX-1', LATER);

      expect(await port.all()).toEqual(
        new Map([
          ['AX-1', LATER],
          ['AX-2', FIRST],
        ]),
      );
    });

    it('loses none of several added at once', async () => {
      const { port } = subject();
      const keys = Array.from({ length: 10 }, (_, n) => `AX-${String(n)}`);

      await Promise.all(keys.map((key) => port.add(key, FIRST)));

      expect([...(await port.all()).keys()].sort(compareCodeUnits)).toEqual(keys);
    });
  });
}
