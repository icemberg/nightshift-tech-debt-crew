import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import {
  appendText,
  fileExists,
  readText,
  removeTree,
  writeText,
} from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const TS = NOW.toISOString();

function lineOf(event: string): string {
  return JSON.stringify({ ts: TS, level: 'info', event, data: {} });
}

describe('JsonlRunLog', () => {
  const folders = new TempFolders();
  let path: string;

  beforeEach(() => {
    path = join(folders.create('log'), 'runs', 'events.jsonl');
  });

  afterEach(() => {
    folders.removeAll();
  });

  function runLog(): JsonlRunLog {
    return new JsonlRunLog({ path, clock: new FixedClock(), secrets: ['correct-horse-battery'] });
  }

  function append(log: JsonlRunLog, event: string): Promise<void> {
    return log.append({ level: 'info', event, data: {} });
  }

  async function eventNames(): Promise<readonly string[]> {
    return (await runLog().readAll()).map((event) => event.event);
  }

  it('writes one JSON object per line, starting with the time', async () => {
    const log = runLog();
    await log.append({ level: 'info', event: 'fix.started', taskKey: 'AX-1', data: { n: 1 } });
    await append(log, 'fix.completed');

    expect(readText(path)).toBe(
      [
        `{"ts":"${TS}","level":"info","event":"fix.started","taskKey":"AX-1","data":{"n":1}}`,
        lineOf('fix.completed'),
        '',
      ].join('\n'),
    );
  });

  it('keeps a message with line breaks on one line', async () => {
    await runLog().append({ level: 'info', event: 'x', data: { text: 'a\nb\r\n\u2028c' } });

    expect(readText(path).trimEnd().split('\n')).toHaveLength(1);
    expect((await runLog().readAll()).at(0)?.data).toEqual({ text: 'a\nb\r\n\u2028c' });
  });

  it('redacts before it writes', async () => {
    const data = { output: 'using correct-horse-battery', token: 'other' };
    await runLog().append({ level: 'info', event: 'x', data });

    expect(readText(path)).not.toContain('correct-horse-battery');
    expect((await runLog().readAll()).at(0)?.data).toEqual({
      output: 'using [redacted]',
      token: '[redacted]',
    });
  });

  it('keeps the order of events appended at once, as they were at that moment', async () => {
    const log = runLog();
    const data = { n: 0 };
    const writes = Array.from({ length: 20 }, (_, n) => {
      data.n = n;
      return log.append({ level: 'info', event: 'x', data });
    });
    await Promise.all(writes);

    expect((await log.readAll()).map((event) => event.data.n)).toEqual([...writes.keys()]);
  });

  it('continues the same file after a restart, and reading creates none', async () => {
    expect(await eventNames()).toEqual([]);
    expect(fileExists(path)).toBe(false);

    await append(runLog(), 'shift.started');
    await append(runLog(), 'shift.resumed');

    expect(await eventNames()).toEqual(['shift.started', 'shift.resumed']);
  });

  describe('what it keeps in memory', () => {
    it('is used again while the size of the file stays the same', async () => {
      const log = runLog();
      await append(log, 'a');
      await log.readAll();
      writeText(path, `${lineOf('z')}\n`);

      expect((await log.readAll()).map(({ event }) => event)).toEqual(['a']);
    });

    it('gives way to what another process has written', async () => {
      const log = runLog();
      await append(log, 'a');
      await log.readAll();
      await append(runLog(), 'other');
      await append(log, 'c');

      expect((await log.readAll()).map(({ event }) => event)).toEqual(['a', 'other', 'c']);
    });

    it('holds its own events exactly as the file does', async () => {
      const log = runLog();
      await log.readAll();
      const data = { token: 'secret', when: undefined, n: 1 };
      await log.append({ level: 'info', event: 'a', taskKey: 'AX-1', data });
      const before = await log.readAll();
      await append(log, 'b');

      expect(await log.readAll()).toEqual(await runLog().readAll());
      // A list that was given out never grows afterwards.
      expect(before).toHaveLength(1);
    });
  });

  describe('after a crash in the middle of a write', () => {
    it('skips an unfinished last line when reading, without changing the file', async () => {
      const content = `${lineOf('a')}\n${lineOf('b').slice(0, 30)}`;
      writeText(path, content);

      expect(await eventNames()).toEqual(['a']);
      expect(readText(path)).toBe(content);
    });

    it.each([
      ['is cut off', lineOf('b').slice(0, 30)],
      ['holds zero bytes', '\0\0\0\0'],
    ])('removes a last line that %s, and says so', async (_label, unfinished) => {
      writeText(path, `${lineOf('a')}\n${unfinished}`);

      await append(runLog(), 'c');

      const events = await runLog().readAll();
      expect(events.map((event) => event.event)).toEqual(['a', 'log.repaired', 'c']);
      expect(events.at(1)).toMatchObject({
        level: 'warn',
        data: { droppedChars: unfinished.length },
      });
    });

    it('keeps a last line that only lacks its line break', async () => {
      writeText(path, `${lineOf('a')}\n${lineOf('b')}`);

      expect(await eventNames()).toEqual(['a', 'b']);
      await append(runLog(), 'c');

      expect(await eventNames()).toEqual(['a', 'b', 'c']);
    });
  });

  it.each([
    ['is not JSON', 'oops'],
    ['is cut off', lineOf('b').slice(0, 30)],
    ['is empty', ''],
    ['has the wrong shape', '{"event":"b"}'],
  ])('refuses a log whose second line %s, naming the line', async (_label, bad) => {
    writeText(path, `${lineOf('a')}\n${bad}\n${lineOf('c')}\n`);

    const error = await rejectionOf(runLog().readAll());

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code: 'RUN_LOG_CORRUPT', context: { path } });
    expect((error as Error).message).toContain('line 2');
  });

  it('reports a log it cannot read or write, and recovers once it can', async () => {
    const log = runLog();
    // A folder in the place of the file.
    writeText(join(path, 'file.txt'), 'x');

    expect(await rejectionOf(log.readAll())).toMatchObject({ code: 'RUN_LOG_UNREADABLE' });
    expect(await rejectionOf(append(log, 'lost'))).toBeInstanceOf(PermanentError);
    removeTree(path);
    await append(log, 'kept');

    expect(await eventNames()).toEqual(['kept']);
  });

  it('repairs the last line after a write of its own failed half way', async () => {
    const log = runLog();
    await append(log, 'a');
    const before = readText(path);
    removeTree(path);
    writeText(join(path, 'file.txt'), 'x');

    expect(await rejectionOf(append(log, 'lost'))).toMatchObject({ code: 'RUN_LOG_WRITE_FAILED' });
    removeTree(path);
    writeText(path, before);
    appendText(path, '{"ts":');
    await append(log, 'b');

    expect(await eventNames()).toEqual(['a', 'log.repaired', 'b']);
  });
});
