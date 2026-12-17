import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { IllegalTransitionError } from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { TERMINAL_STATUSES, type TaskStatus } from '../../../src/domain/model/task-status.ts';
import {
  TASK_EVENT_TYPES,
  TRANSITION_TABLE,
} from '../../../src/domain/policies/task-state-machine.ts';
import { NOW, anIssue, eventOf } from '../../support/domain.ts';

function reachableFromQueued(): ReadonlySet<TaskStatus> {
  const reached = new Set<TaskStatus>(['QUEUED']);
  let grew = true;
  while (grew) {
    const before = reached.size;
    for (const rule of TRANSITION_TABLE.filter((entry) => reached.has(entry.from))) {
      reached.add(rule.to);
    }
    grew = reached.size > before;
  }
  return reached;
}

const REACHABLE = reachableFromQueued();
const events = fc.array(fc.constantFrom(...TASK_EVENT_TYPES), { maxLength: 40 });
const maxAttempts = fc.integer({ min: 1, max: 4 });

/** Applies each event; an illegal one leaves the task as it was. Calls `onStep` for each try. */
function replay(
  limit: number,
  types: readonly (typeof TASK_EVENT_TYPES)[number][],
  onStep: (before: FixTask, type: string, after: FixTask, refused: boolean) => void,
): void {
  let task = FixTask.queue(anIssue(), { maxAttempts: limit, now: NOW });
  for (const type of types) {
    const before = task;
    let refused = false;
    try {
      task = task.transition(eventOf(type), NOW);
    } catch (error) {
      if (!(error instanceof IllegalTransitionError)) {
        throw error;
      }
      refused = true;
    }
    onStep(before, type, task, refused);
  }
}

describe('task lifecycle properties', () => {
  it('only ever moves along the transition table, to statuses reachable from QUEUED', async () => {
    await fc.assert(
      fc.property(maxAttempts, events, (limit, types) => {
        replay(limit, types, (before, type, after, refused) => {
          expect(REACHABLE.has(after.status)).toBe(true);
          if (!refused) {
            const rule = TRANSITION_TABLE.find(
              (entry) => entry.from === before.status && entry.event === type,
            );
            expect(rule?.to).toBe(after.status);
          }
        });
      }),
    );
  });

  it('never uses more attempts than the task allows', async () => {
    await fc.assert(
      fc.property(maxAttempts, events, (limit, types) => {
        replay(limit, types, (_before, _type, after) => {
          expect(after.attempts.length).toBeLessThanOrEqual(limit);
        });
      }),
    );
  });

  it('never leaves a terminal status', async () => {
    await fc.assert(
      fc.property(maxAttempts, events, (limit, types) => {
        replay(limit, types, (before, _type, after) => {
          if (TERMINAL_STATUSES.includes(before.status)) {
            expect(after).toBe(before);
          }
        });
      }),
    );
  });
});
