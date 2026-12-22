import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import { FixTask, type FixTaskState } from '../../../src/domain/model/fix-task.ts';
import { TASK_STATUSES } from '../../../src/domain/model/task-status.ts';
import { retryWhileLocked } from '../../../src/infrastructure/persistence/atomic-file.ts';
import { FileTaskLedger } from '../../../src/infrastructure/persistence/file-task-ledger.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { A_DESCRIPTION, NOW, anIssue, stateOf, taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { fileExists, readText, writeText } from '../../support/harness-fs.ts';
import { nightTasks } from '../../support/night-fixture.ts';
import { TempFolders } from '../../support/temp-folders.ts';

function queued(key: string): FixTask {
  return FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW });
}

function systemError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** A clock that runs `onWait` at each wait, so a test can free a lock while the ledger waits. */
class HookedClock extends FixedClock {
  public waits = 0;
  readonly #onWait: () => void;

  public constructor(onWait: () => void) {
    super();
    this.#onWait = onWait;
  }

  public override wait(ms: number): Promise<void> {
    this.waits += 1;
    this.#onWait();
    return super.wait(ms);
  }
}

describe('FileTaskLedger', () => {
  const folders = new TempFolders();
  let path: string;

  beforeEach(() => {
    path = join(folders.create('ledger'), 'runs', 'ledger.json');
  });

  afterEach(() => {
    folders.removeAll();
  });

  function ledger(clock = new FixedClock()): FileTaskLedger {
    return new FileTaskLedger(path, clock);
  }

  it('starts empty only when there is no file, and does not create one by reading', async () => {
    expect(await ledger().all()).toEqual([]);
    expect(fileExists(path)).toBe(false);
  });

  it.each(TASK_STATUSES)('gives a %s task back unchanged after a restart', async (status) => {
    const task = taskIn(status);
    await ledger().save(task);

    const restored = await ledger().get('AX-1');

    expect(restored).toBeInstanceOf(FixTask);
    expect(restored).toEqual(task);
  });

  it('keeps every field of an issue, the optional ones present or absent', async () => {
    const extra = { cleanCodeAttribute: 'CLEAR', hasSecurityImpact: true };
    const full = anIssue({ key: 'AX-1', ...extra });
    const bare = anIssue({ key: 'AX-2', line: undefined });
    for (const issue of [full, bare]) {
      await ledger().save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
    }

    expect((await ledger().all()).map((task) => task.issue)).toEqual([full, bare]);
  });

  it.each([undefined, 'NaN now sorts last.'])(
    'keeps the description of a fix, with the behaviour change %j',
    async (behaviourChange) => {
      const description = {
        ...A_DESCRIPTION,
        ...(behaviourChange === undefined ? {} : { behaviourChange }),
      };
      const task = taskIn('FIXED').transition({ type: 'fix_described', description }, NOW);
      await ledger().save(task);

      expect(await ledger().get('AX-1')).toEqual(task);
    },
  );

  it('reads the ledger of the night of 2026-12-21, which knew no descriptions', () => {
    expect(nightTasks()).toHaveLength(45);
  });

  it('loses no task when many are saved at once', async () => {
    const shared = ledger();
    const keys = Array.from({ length: 20 }, (_, index) => `AX-${String(index)}`);

    await Promise.all(keys.map((key) => shared.save(queued(key))));

    expect((await ledger().all()).map((task) => task.issue.key)).toEqual(keys);
  });

  it('keeps the old ledger when a crash left a half-written temp file', async () => {
    await ledger().save(queued('AX-1'));
    writeText(`${path}.tmp`, '{"version":1,"tasks":[{"iss');

    expect(await ledger().all()).toHaveLength(1);
    await ledger().save(queued('AX-2'));

    expect(await ledger().all()).toHaveLength(2);
    expect(fileExists(`${path}.tmp`)).toBe(false);
  });

  describe('a corrupt file', () => {
    const good = stateOf(queued('AX-1'));
    const file = (tasks: readonly unknown[], version: unknown = 1): string =>
      JSON.stringify({ version, tasks });
    const unknownImpact = { ...good.issue, hasSecurityImpact: undefined };

    it.each([
      ['is empty', ''],
      ['holds only spaces', '  \n'],
      ['holds zero bytes after a power cut', '\0\0\0\0'],
      ['is cut off', file([good]).slice(0, -20)],
      ['is another kind of JSON', '[]'],
      ['is null', 'null'],
      ['has an unknown version', file([good], 2)],
      ['has no tasks field', '{"version":1}'],
      ['has an unknown status', file([{ ...good, status: 'DONE' }])],
      ['has an unknown field', file([{ ...good, extra: true }])],
      ['does not say if an issue affects security', file([{ ...good, issue: unknownImpact }])],
      ['has a branch that is not the key\u2019s own', file([{ ...good, branch: 'main' }])],
      ['has the same key twice', file([good, good])],
    ])('that %s stops every call and is never overwritten', async (_label, content) => {
      writeText(path, content);

      const calls: readonly (() => Promise<unknown>)[] = [
        () => ledger().all(),
        () => ledger().get('AX-1'),
        () => ledger().save(queued('AX-2')),
      ];
      for (const call of calls) {
        const error = await rejectionOf(call());
        expect(error).toBeInstanceOf(PermanentError);
        expect(error).toMatchObject({ code: 'LEDGER_CORRUPT', context: { path } });
        expect((error as Error).message).toContain(path);
      }
      expect(readText(path)).toBe(content);
    });
  });

  it('reports a ledger it cannot read, instead of starting empty', async () => {
    // A folder in its place is unreadable as a file on every OS.
    writeText(join(path, 'file.txt'), 'x');

    expect(await rejectionOf(ledger().all())).toMatchObject({ code: 'LEDGER_UNREADABLE' });
  });

  it('reports a ledger it cannot write', async () => {
    // The parent "folder" is a file.
    writeText(join(path, '..'), 'x');

    const error = await rejectionOf(ledger().save(queued('AX-1')));

    expect(error).toBeInstanceOf(PermanentError);
  });

  it('refuses a task it could not read back, and keeps working', async () => {
    const shared = ledger();
    const broken: FixTaskState = { ...stateOf(queued('AX-1')), maxAttempts: Number.NaN };

    expect(await rejectionOf(shared.save(broken))).toMatchObject({ code: 'LEDGER_WRITE_FAILED' });
    await shared.save(queued('AX-2'));

    expect((await shared.all()).map((task) => task.issue.key)).toEqual(['AX-2']);
  });

  // Only Windows refuses to replace a file that is open; retryWhileLocked is tested on both.
  describe.runIf(process.platform === 'win32')('while another program has the file open', () => {
    it('waits for it to be closed', async () => {
      await ledger().save(queued('AX-1'));
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp file of this test
      const handle = openSync(path, 'r');
      const clock = new HookedClock(() => {
        if (clock.waits === 2) {
          closeSync(handle);
        }
      });

      await ledger(clock).save(queued('AX-2'));

      expect(clock.waits).toBe(2);
      expect(await ledger().all()).toHaveLength(2);
    });

    it('gives up after a second and leaves the old ledger intact', async () => {
      await ledger().save(queued('AX-1'));
      const before = readText(path);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- temp file of this test
      const handle = openSync(path, 'r');
      try {
        const error = await rejectionOf(ledger().save(queued('AX-2')));

        expect(error).toBeInstanceOf(PermanentError);
        expect(error).toMatchObject({ code: 'LEDGER_WRITE_FAILED' });
        expect(readText(path)).toBe(before);
      } finally {
        closeSync(handle);
      }
    });
  });
});

describe('retryWhileLocked', () => {
  /** Fails with each code in turn, then succeeds. */
  function failing(codes: readonly string[]): { action: () => Promise<void>; calls: () => number } {
    let calls = 0;
    const action = (): Promise<void> => {
      const code = codes.at(calls);
      calls += 1;
      return code === undefined ? Promise.resolve() : Promise.reject(systemError(code));
    };
    return { action, calls: () => calls };
  }

  it('tries again while the file is locked', async () => {
    const clock = new FixedClock();
    const locked = failing(['EPERM', 'EACCES', 'EBUSY']);

    await retryWhileLocked(clock, locked.action);

    expect(locked.calls()).toBe(4);
    expect(clock.now().getTime() - NOW.getTime()).toBe(600);
  });

  it('throws the last error after 5 tries, about a second in', async () => {
    const clock = new FixedClock();
    const locked = failing(Array.from({ length: 6 }, () => 'EPERM'));

    expect(await rejectionOf(retryWhileLocked(clock, locked.action))).toMatchObject({
      code: 'EPERM',
    });
    expect(locked.calls()).toBe(5);
    expect(clock.now().getTime() - NOW.getTime()).toBe(1_000);
  });

  it('does not retry any other error', async () => {
    const full = failing(['ENOSPC']);

    expect(await rejectionOf(retryWhileLocked(new FixedClock(), full.action))).toMatchObject({
      code: 'ENOSPC',
    });
    expect(full.calls()).toBe(1);
  });
});
