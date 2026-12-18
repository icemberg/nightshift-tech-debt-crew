import { describe, expect, it } from 'vitest';

import type { GateAnalysis } from '../../../src/domain/policies/gate-result.ts';
import type { QualityGate } from '../../../src/domain/ports/quality-gate.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

export interface QualityGateDriver {
  /** SonarQube finishes these analyses of the pull request, in order, after any before them. */
  analyse(pr: number, ...analyses: GateAnalysis[]): Promise<void>;
}

const PR = 7;
const OLD = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const NEW = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3';
const CONDITIONS = [{ metric: 'new_coverage', actual: '61.5', threshold: '80' }];

export function qualityGateContract(
  name: string,
  create: () => Promise<ContractSubject<QualityGate, QualityGateDriver>>,
): void {
  describe(`${name} meets the QualityGate contract`, () => {
    const subject = subjectPerTest(create);

    it('reports PENDING before any analysis', async () => {
      const { port } = subject();

      expect(await port.status({ pr: PR, sha: NEW })).toEqual({
        status: 'PENDING',
        analyzedSha: undefined,
        failedConditions: [],
      });
    });

    it('reports the verdict for the asked commit once it is analysed', async () => {
      const { port, driver } = subject();
      await port.status({ pr: PR, sha: NEW });
      await driver.analyse(PR, { sha: NEW, status: 'PASSED', failedConditions: [] });

      expect(await port.status({ pr: PR, sha: NEW })).toEqual({
        status: 'PASSED',
        analyzedSha: NEW,
        failedConditions: [],
      });
    });

    describe('a result for an older commit reads as PENDING', () => {
      it.each(['PASSED', 'FAILED'] as const)('even when the older commit %s', async (status) => {
        const { port, driver } = subject();
        await driver.analyse(PR, { sha: OLD, status, failedConditions: CONDITIONS });

        expect(await port.status({ pr: PR, sha: NEW })).toEqual({
          status: 'PENDING',
          analyzedSha: OLD,
          failedConditions: [],
        });
      });

      it('until the asked commit is analysed, then gives its own result', async () => {
        const { port, driver } = subject();
        await driver.analyse(PR, { sha: OLD, status: 'PASSED', failedConditions: [] });
        await port.status({ pr: PR, sha: NEW });
        await driver.analyse(PR, { sha: NEW, status: 'FAILED', failedConditions: CONDITIONS });

        const expected = { status: 'FAILED', analyzedSha: NEW, failedConditions: CONDITIONS };
        expect(await port.status({ pr: PR, sha: NEW })).toEqual(expected);
        expect(await port.status({ pr: PR, sha: NEW })).toEqual(expected);
      });
    });

    it('keeps the analyses of each pull request apart', async () => {
      const { port, driver } = subject();
      await driver.analyse(PR, { sha: NEW, status: 'PASSED', failedConditions: [] });

      expect((await port.status({ pr: PR + 1, sha: NEW })).status).toBe('PENDING');
    });
  });
}
