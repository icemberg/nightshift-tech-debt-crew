import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  fakeCliArgs,
  installFakeBinaries,
  type FakeBinaries,
} from '../../support/bin/fake-binaries.ts';
import type { FakeBin, FakeCliScenario } from '../../support/bin/fake-cli.ts';
import {
  fileExists,
  makeDirLink,
  makeTempDir,
  readText,
  realPath,
  removeTree,
  writeText,
} from '../../support/harness-fs.ts';
import { runProcess, type ProcessResult } from '../../support/process.ts';

describe('fake CLIs', { timeout: 30_000 }, () => {
  let fakes: FakeBinaries | undefined;
  const folders: string[] = [];

  afterEach(() => {
    fakes?.cleanup();
    fakes = undefined;
    for (const folder of folders.splice(0)) {
      removeTree(folder);
    }
  });

  function install(scenarios: Partial<Record<FakeBin, FakeCliScenario>>): FakeBinaries {
    fakes = installFakeBinaries(scenarios);
    return fakes;
  }

  function folder(): string {
    const path = makeTempDir('fake-cli-work');
    folders.push(path);
    return path;
  }

  function run(bin: FakeBin, args: readonly string[], cwd: string): Promise<ProcessResult> {
    const env = fakes?.env ?? {};
    return runProcess(process.execPath, [...fakeCliArgs(bin), ...args], { cwd, env });
  }

  it('fake tirion writes files under --cd, prints its result and records the call', async () => {
    const fake = install({
      tirion: {
        rules: [
          {
            args: ['--cd'],
            exitCode: 0,
            stdout: '{"status":"completed"}',
            writeFiles: { 'src/App.java': 'class App {}\n' },
          },
        ],
      },
    });
    const target = folder();
    const cwd = folder();
    const args = ['--cd', target, '--mode', 'build'];

    const result = await run('tirion', args, cwd);

    expect(result).toEqual({ code: 0, stdout: '{"status":"completed"}', stderr: '' });
    expect(readText(join(target, 'src/App.java'))).toBe('class App {}\n');
    expect(fake.calls()).toEqual([{ bin: 'tirion', args, cwd: realPath(cwd) }]);
  });

  it('records the canonical working folder when run from a linked folder', async () => {
    const fake = install({ mvn: { rules: [{ args: [], exitCode: 0 }] } });
    const root = folder();
    const real = join(root, 'real');
    const linked = join(root, 'linked');
    writeText(join(real, 'keep.txt'), 'x');
    makeDirLink(real, linked);

    await run('mvn', ['-v'], linked);

    expect(fake.calls()).toEqual([{ bin: 'mvn', args: ['-v'], cwd: realPath(real) }]);
  });

  it('fake mvn exits with the scripted code and output, and deletes files', async () => {
    install({
      mvn: {
        rules: [
          {
            args: ['test'],
            exitCode: 1,
            stdout: 'Tests run: 3, Failures: 1',
            deleteFiles: ['a.txt'],
          },
        ],
      },
    });
    const cwd = folder();
    writeText(join(cwd, 'a.txt'), 'x');

    const result = await run('mvn', ['test', '-q'], cwd);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe('Tests run: 3, Failures: 1');
    expect(fileExists(join(cwd, 'a.txt'))).toBe(false);
  });

  it('fake gh answers a rule only as often as its times allow', async () => {
    install({
      gh: {
        rules: [
          {
            args: ['pr', 'create'],
            times: 1,
            exitCode: 0,
            stdout: 'https://github.com/x/y/pull/1',
          },
          { args: ['pr', 'create'], exitCode: 1, stderr: 'a pull request already exists' },
        ],
      },
    });
    const cwd = folder();

    expect((await run('gh', ['pr', 'create'], cwd)).code).toBe(0);
    expect(await run('gh', ['pr', 'create'], cwd)).toEqual({
      code: 1,
      stdout: '',
      stderr: 'a pull request already exists',
    });
  });

  it('fake gh remembers pull requests when stateful, but a rule still wins', async () => {
    const fake = install({
      gh: { rules: [{ args: ['pr', 'view', '1'], times: 1, exitCode: 4 }], stateful: true },
    });
    const cwd = folder();
    const body = join(cwd, 'body.md');
    writeText(body, 'The body.');

    await run('gh', ['pr', 'create', '--head', 'b', '--base', 'main', '--body-file', body], cwd);

    expect((await run('gh', ['pr', 'view', '1', '--json', 'body'], cwd)).code).toBe(4);
    expect((await run('gh', ['pr', 'view', '1', '--json', 'body'], cwd)).stdout).toBe(
      '{"body":"The body."}\n',
    );
    expect(fake.calls()[0]?.input).toBe('The body.');
  });

  it('exits 2 with a clear message when no rule matches', async () => {
    install({});

    const result = await run('gh', ['repo', 'delete'], folder());

    expect(result.code).toBe(2);
    expect(result.stderr).toContain('no scenario rule matches');
  });

  it('refuses to write outside its folder', async () => {
    install({
      tirion: { rules: [{ args: [], exitCode: 0, writeFiles: { '../escape.txt': 'x' } }] },
    });
    const root = folder();
    const target = join(root, 'target');
    writeText(join(target, 'keep.txt'), 'x');

    const result = await run('tirion', ['--cd', target], root);

    expect(result.code).toBe(3);
    expect(fileExists(join(root, 'escape.txt'))).toBe(false);
  });

  it('puts a launcher on PATH that shadows the real tool', async () => {
    const fake = install({
      gh: { rules: [{ args: ['auth', 'status'], exitCode: 0, stdout: 'fake gh' }] },
    });
    const cwd = folder();
    const [command, args] =
      process.platform === 'win32'
        ? ['cmd.exe', ['/d', '/c', 'gh', 'auth', 'status']]
        : ['gh', ['auth', 'status']];

    const result = await runProcess(command, args, { cwd, env: fake.env });

    expect(result.stdout).toContain('fake gh');
    expect(fake.calls().map((call) => [call.bin, call.args])).toEqual([['gh', ['auth', 'status']]]);
  });
});
