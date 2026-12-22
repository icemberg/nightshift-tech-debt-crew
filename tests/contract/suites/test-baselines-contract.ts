import { describe, expect, it } from 'vitest';

import type { TestBaselines } from '../../../src/domain/ports/test-baselines.ts';
import {
  rejectionOf,
  subjectPerTest,
  type ContractOptions,
  type ContractSubject,
} from './contract.ts';

const BASE = 'a'.repeat(40);

export function testBaselinesContract(
  name: string,
  create: () => Promise<ContractSubject<TestBaselines>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the TestBaselines contract`, options, () => {
    const subject = subjectPerTest(create);

    it('knows nothing of a commit it was not told about', async () => {
      expect(await subject().port.get(BASE)).toBeUndefined();
    });

    it('gives back the counts saved for a commit, and only for it', async () => {
      const { port } = subject();
      await port.save(BASE, { tests: 2299, skipped: 15 });
      await port.save(BASE, { tests: 2299, skipped: 15 });

      expect(await port.get(BASE)).toEqual({ tests: 2299, skipped: 15 });
      expect(await port.get('b'.repeat(40))).toBeUndefined();
    });

    it.each(['main', '../ledger', 'A'.repeat(40), 'a'.repeat(39)])(
      'refuses %j, which is no commit id',
      async (commit) => {
        const { port } = subject();

        expect(await rejectionOf(port.get(commit))).toMatchObject({ code: 'INVALID_COMMIT' });
        expect(await rejectionOf(port.save(commit, { tests: 1, skipped: 0 }))).toMatchObject({
          code: 'INVALID_COMMIT',
        });
      },
    );
  });
}
