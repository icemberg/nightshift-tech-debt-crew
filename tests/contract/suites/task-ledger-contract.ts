import { describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import type { TaskLedger } from '../../../src/domain/ports/task-ledger.ts';
import { NOW, anIssue, eventOf } from '../../support/domain.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

function queued(key: string): FixTask {
  return FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW, brief: 'Try this.' });
}

export function taskLedgerContract(
  name: string,
  create: () => Promise<ContractSubject<TaskLedger>>,
): void {
  describe(`${name} meets the TaskLedger contract`, () => {
    const subject = subjectPerTest(create);

    it('returns a saved task by its key', async () => {
      const { port } = subject();
      const task = queued('AX-1');

      await port.save(task);

      expect(await port.get('AX-1')).toEqual(task);
    });

    it('returns undefined for a key it has never saved', async () => {
      const { port } = subject();

      expect(await port.get('AX-404')).toBeUndefined();
    });

    it('updates a task saved again instead of adding another', async () => {
      const { port } = subject();
      const task = queued('AX-1');
      await port.save(task);

      await port.save(task.transition(eventOf('start_fix'), NOW));

      expect((await port.get('AX-1'))?.status).toBe('FIXING');
      expect(await port.all()).toHaveLength(1);
    });

    it('keeps one copy when the same task is saved twice', async () => {
      const { port } = subject();
      const task = queued('AX-1');

      await port.save(task);
      await port.save(task);

      expect(await port.all()).toEqual([task]);
    });

    it('lists tasks in the order each was first saved', async () => {
      const { port } = subject();
      const first = queued('AX-2');
      await port.save(first);
      await port.save(queued('AX-1'));

      await port.save(first.transition(eventOf('start_fix'), NOW));

      expect((await port.all()).map((task) => task.issue.key)).toEqual(['AX-2', 'AX-1']);
    });
  });
}
