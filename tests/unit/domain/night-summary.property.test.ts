import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { FixTaskState } from '../../../src/domain/model/fix-task.ts';
import { summarizeNight } from '../../../src/domain/model/night-summary.ts';
import { TASK_STATUSES } from '../../../src/domain/model/task-status.ts';
import { nightSpend } from '../../../src/domain/policies/budget.ts';
import { NOW, anIssue } from '../../support/domain.ts';

const tasks: fc.Arbitrary<FixTaskState[]> = fc
  .array(fc.constantFrom(...TASK_STATUSES), { maxLength: 50 })
  .map((statuses) =>
    statuses.map((status, index) => ({
      issue: anIssue({ key: `AX-${String(index)}` }),
      status,
      attempts: [],
      branch: `nightshift/AX-${String(index)}`,
      updatedAt: NOW.toISOString(),
      maxAttempts: 2,
    })),
  );

describe('night summary properties', () => {
  it('counts always add up to the number of tasks in the ledger', async () => {
    await fc.assert(
      fc.property(tasks, (ledger) => {
        const summary = summarizeNight(ledger, { recoveredCrashes: 0, spend: nightSpend([]) });
        const total = Object.values(summary.countsByStatus).reduce((sum, n) => sum + n, 0);

        expect(total).toBe(ledger.length);
        expect(summary.totalTasks).toBe(ledger.length);
        expect(summary.needsHuman).toHaveLength(summary.countsByStatus.NEEDS_HUMAN);
      }),
    );
  });
});
