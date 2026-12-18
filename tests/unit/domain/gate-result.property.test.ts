import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { gateResultForCommit } from '../../../src/domain/policies/gate-result.ts';

const HEX_DIGITS = Array.from('0123456789abcdefABCDEF', (digit) => digit);
const fullSha = fc.string({ unit: fc.constantFrom(...HEX_DIGITS), minLength: 40, maxLength: 40 });
const analysisStatus = fc.constantFrom('PASSED', 'FAILED');
const conditions = fc.array(fc.record({ metric: fc.string({ maxLength: 20 }) }), { maxLength: 3 });

describe('gate result properties', () => {
  it('reads an analysis of any other commit as PENDING with no conditions', async () => {
    await fc.assert(
      fc.property(
        fc.tuple(fullSha, fullSha).filter(([a, b]) => a.toLowerCase() !== b.toLowerCase()),
        analysisStatus,
        conditions,
        ([asked, analysed], status, failedConditions) => {
          const result = gateResultForCommit(asked, { sha: analysed, status, failedConditions });

          expect(result.status).toBe('PENDING');
          expect(result.analyzedSha).toBe(analysed);
          expect(result.failedConditions).toEqual([]);
        },
      ),
    );
  });

  it('gives the asked commit its own verdict whatever the case of its SHA', async () => {
    await fc.assert(
      fc.property(fullSha, analysisStatus, conditions, (sha, status, failedConditions) => {
        const result = gateResultForCommit(sha.toUpperCase(), {
          sha: sha.toLowerCase(),
          status,
          failedConditions,
        });

        expect(result.status).toBe(status);
        expect(result.failedConditions).toEqual(failedConditions);
      }),
    );
  });
});
