import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import type { HandOverCause } from '../../../src/domain/model/hand-over-cause.ts';
import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';
import { FileHandedOverIssues } from '../../../src/infrastructure/persistence/file-handed-over-issues.ts';
import { formatLedger } from '../../../src/infrastructure/persistence/ledger-format.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { anIssue, drive, LATER, NOW, stateOf } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { fileExists, writeText } from '../../support/harness-fs.ts';
import { nightTasks } from '../../support/night-fixture.ts';
import { TempFolders } from '../../support/temp-folders.ts';

describe('FileHandedOverIssues', () => {
  const folders = new TempFolders();
  let state: string;
  let path: string;

  beforeEach(() => {
    state = folders.create('state');
    path = join(state, 'handed-over.json');
  });

  afterEach(() => {
    folders.removeAll();
  });

  const issues = (): FileHandedOverIssues =>
    new FileHandedOverIssues({ path, ledgersFolder: state }, new FixedClock());

  function handedOver(key: string, cause?: HandOverCause, at = NOW): FixTask {
    const queued = FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW });
    const task = queued.transition({ type: 'escalate', reason: 'x', cause: cause ?? 'fix' }, at);
    return cause === undefined
      ? FixTask.restore({ ...stateOf(task), handOverCause: undefined })
      : task;
  }

  function writeLedger(night: string, tasks: readonly FixTask[]): void {
    writeText(join(state, night, 'ledger.json'), formatLedger(tasks));
  }

  it('begins with the hand-overs in the ledgers of earlier nights, and reading writes nothing', async () => {
    const ready = drive(FixTask.queue(anIssue({ key: 'AX-9' }), { maxAttempts: 2, now: NOW }), [
      ...(['start_fix', 'fix_committed', 'pr_opened', 'gate_passed'] as const),
    ]);
    writeLedger('2026-01-01', [handedOver('AX-1'), handedOver('AX-2', 'fix'), ready]);
    writeLedger('2026-01-02', [handedOver('AX-1', 'fix', LATER)]);

    expect(await issues().all()).toEqual(
      new Map([
        ['AX-1', LATER.toISOString()],
        ['AX-2', NOW.toISOString()],
      ]),
    );
    expect(fileExists(path)).toBe(false);
  });

  it('leaves out dry runs, other folders, and hand-overs that say nothing about the issue', async () => {
    writeLedger('2026-01-01-dry-run', [handedOver('AX-1', 'fix')]);
    writeLedger('test-baselines', [handedOver('AX-2', 'fix')]);
    writeLedger('2026-01-02', [handedOver('AX-3', 'crew'), handedOver('AX-4', 'outage')]);
    writeText(join(state, '2026-01-03', 'runs.sqlite'), 'a night without a ledger');

    expect(await issues().all()).toEqual(new Map());
  });

  it('keeps the first fill when it adds one', async () => {
    writeLedger('2026-01-01', [handedOver('AX-1')]);

    await issues().add('AX-2', LATER.toISOString());

    expect([...(await issues().all()).keys()].sort(compareCodeUnits)).toEqual(['AX-1', 'AX-2']);
  });

  it('finds the five issues of the first night', async () => {
    writeLedger('2026-12-21', nightTasks());

    expect((await issues().all()).size).toBe(5);
  });

  it.each([
    ['its own file', () => path],
    ['a ledger', () => join(state, '2026-01-01', 'ledger.json')],
  ])('names %s when it cannot be read, and never starts empty instead', async (_what, broken) => {
    writeText(broken(), '{');

    const error = await rejectionOf(issues().all());

    expect(error).toMatchObject({ code: 'HANDED_OVER_UNREADABLE' });
    expect((error as Error).message).toContain(broken());
    expect(await rejectionOf(issues().add('AX-1', NOW.toISOString()))).toMatchObject({
      code: 'HANDED_OVER_UNREADABLE',
    });
  });
});
