import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import {
  batchLauncherArgs,
  isBatchLauncher,
} from '../../../src/infrastructure/process/windows-launcher.ts';

const MVN = 'C:\\Program Files (x86)\\maven\\bin\\mvn.cmd';
const UNSAFE = ['%', '"', '!', '&', '|', '<', '>', '^', '\n', '\r', '\t', '\0', '\u007F', '\u0085'];

function errorFrom(action: () => unknown): PermanentError {
  try {
    action();
  } catch (error) {
    if (error instanceof PermanentError) {
      return error;
    }
  }
  throw new Error('Expected a PermanentError');
}

describe('isBatchLauncher', () => {
  it.each(['mvn.cmd', 'MVN.CMD', 'x.bat'])('is true for %s on Windows', (file) => {
    expect(isBatchLauncher(file, 'win32')).toBe(true);
  });

  it('is false for programs, and for any file on Linux', () => {
    expect(isBatchLauncher('gh.exe', 'win32')).toBe(false);
    expect(isBatchLauncher('mvn.cmd', 'linux')).toBe(false);
  });
});

describe('batchLauncherArgs', () => {
  it('quotes the launcher and every argument for cmd.exe', () => {
    expect(batchLauncherArgs(MVN, ['-q', 'a b', '', 'C:\\trail\\', '\\\\'])).toEqual([
      '/d',
      '/v:off',
      '/s',
      '/c',
      `""${MVN}" "-q" "a b" "" "C:\\trail\\\\" "\\\\\\\\""`,
    ]);
  });

  it.each(UNSAFE.map((character) => [JSON.stringify(character), character]))(
    'refuses an argument with %s, naming its position and not its text',
    (_label, character) => {
      const error = errorFrom(() => batchLauncherArgs(MVN, ['test', `secret${character}text`]));

      expect(error.code).toBe('UNSAFE_ARGUMENT');
      expect(error.message).toContain('Argument 2');
      expect(error.message).not.toContain('secret');
    },
  );

  it('refuses a launcher in a folder whose name cmd.exe could act on', () => {
    expect(errorFrom(() => batchLauncherArgs('C:\\%TEMP%\\mvn.cmd', [])).code).toBe(
      'UNSAFE_ARGUMENT',
    );
  });

  it('refuses a command line that cmd.exe would cut off', () => {
    expect(errorFrom(() => batchLauncherArgs(MVN, ['x'.repeat(6_000)])).code).toBe(
      'COMMAND_TOO_LONG',
    );
  });
});
