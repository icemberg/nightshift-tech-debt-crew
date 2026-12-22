import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ShiftLock } from '../../../src/domain/ports/shift-lock.ts';
import { FileShiftLock } from '../../../src/infrastructure/lock/file-shift-lock.ts';
import { askChannel } from '../../../src/infrastructure/lock/lock-channel.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { fileExists, readText, writeText } from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const NIGHT = '2026-01-01';

describe('FileShiftLock', { timeout: 30_000 }, () => {
  const folders = new TempFolders();
  let path: string;
  let asked: number;
  let held: ShiftLock[];

  beforeEach(() => {
    path = join(folders.create('lock'), 'state', 'shift.lock');
    asked = 0;
    held = [];
  });

  afterEach(async () => {
    await Promise.all(held.map((lock) => lock.release()));
    folders.removeAll();
  });

  const aLock = (): FileShiftLock =>
    new FileShiftLock({ path, containers: [], clock: new FixedClock(), stopWithinMs: 300 });

  function take(lock = aLock()) {
    held.push(lock);
    return lock.acquire(NIGHT, () => {
      asked += 1;
    });
  }

  const written = () => JSON.parse(readText(path)) as Record<string, unknown>;

  /** Leaves the file of a process that was killed, with some fields replaced. */
  async function leaveStale(changes: Record<string, unknown> = {}): Promise<void> {
    const lock = aLock();
    await take(lock);
    const text = JSON.stringify({ ...written(), ...changes });
    await lock.release();
    writeText(path, text);
  }

  it('goes to exactly one of many that start at once', async () => {
    const attempts = await Promise.all(Array.from({ length: 8 }, () => take()));

    expect(attempts.filter(({ kind }) => kind === 'ACQUIRED')).toHaveLength(1);
  });

  it('goes to exactly one of many that find the same dead lock at once', async () => {
    await leaveStale();

    const attempts = await Promise.all(Array.from({ length: 8 }, () => take()));

    expect(attempts.filter(({ kind }) => kind === 'ACQUIRED')).toHaveLength(1);
  });

  it('does not take a process that reuses the pid of a dead shift for that shift', async () => {
    // This process is alive and has the pid, but nobody answers with the token.
    await leaveStale({ pid: process.pid, token: 'f'.repeat(64) });

    expect(await aLock().running()).toBeUndefined();
    expect((await take()).kind).toBe('ACQUIRED');
  });

  it('answers and obeys only with its token', async () => {
    await take();
    const { channel, token } = written() as { channel: string; token: string };
    const wrong = '0'.repeat(64);

    expect(await askChannel(channel, { token: wrong, ask: 'stop' })).toBe('GONE');
    expect(await askChannel(channel, { token: '', ask: 'ping' })).toBe('GONE');
    expect(asked).toBe(0);
    expect(await askChannel(channel, { token, ask: 'ping' })).toBe('ANSWERED');
    expect(asked).toBe(0);
    expect(await askChannel(channel, { token, ask: 'stop' })).toBe('ANSWERED');
    expect(asked).toBe(1);
  });

  it('has a new token and a new address each time', async () => {
    const seen: unknown[] = [];
    for (let round = 0; round < 2; round += 1) {
      const lock = aLock();
      await take(lock);
      const { token, channel } = written();
      seen.push(token, channel);
      await lock.release();
    }

    expect(new Set(seen).size).toBe(4);
  });

  it.each([
    ['no JSON', '{ "pid": 1'],
    ['another address', JSON.stringify({ version: 1, channel: '/etc/passwd' })],
  ])('refuses a file it cannot trust (%s), rather than run beside a shift', async (_what, text) => {
    writeText(path, text);

    expect(await rejectionOf(take())).toMatchObject({ code: 'SHIFT_LOCK_CORRUPT' });
    expect(readText(path)).toBe(text);
  });

  it('releases only its own lock', async () => {
    const lock = aLock();
    await take(lock);
    const other = JSON.stringify({ ...written(), token: 'a'.repeat(64) });
    writeText(path, other);

    await lock.release();

    expect(readText(path)).toBe(other);
  });

  it('writes nothing when it is only asked', async () => {
    expect(await aLock().running()).toBeUndefined();
    expect(await aLock().askToStop()).toBe('NOT_RUNNING');
    expect(fileExists(join(path, '..'))).toBe(false);
  });

  it('notes no run without holding the lock', async () => {
    expect(await rejectionOf(aLock().noteFixerRun('nightshift-abc123'))).toMatchObject({
      code: 'SHIFT_LOCK_NOT_HELD',
    });
  });
});
