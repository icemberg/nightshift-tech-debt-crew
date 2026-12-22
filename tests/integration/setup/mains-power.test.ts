import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { isOnMainsPower } from '../../../src/infrastructure/setup/mains-power.ts';
import { writeText } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { TempFolders } from '../../support/temp-folders.ts';

describe('isOnMainsPower', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  it.each([
    [{ stdout: 'Online\r\n' }, true],
    [{ stdout: 'Offline\r\n' }, false],
    [{ stdout: 'Unknown\r\n' }, undefined],
    [{ exitCode: 1, stderr: 'no' }, undefined],
    [{ status: 'TIMED_OUT', exitCode: null } as const, undefined],
  ])('reads the answer %j of Windows', async (result, expected) => {
    expect(await isOnMainsPower(new ScriptedRunner(result), 'win32')).toBe(expected);
  });

  it.each<[string, Record<string, string>, boolean | undefined]>([
    ['a desktop', {}, true],
    ['a laptop that is plugged in', { AC: 'Mains 1', BAT0: 'Battery' }, true],
    ['a laptop on battery', { AC: 'Mains 0', BAT0: 'Battery' }, false],
    ['a charger on USB', { AC: 'Mains 0', UCSI: 'USB 1', BAT0: 'Battery' }, true],
    ['a battery alone', { BAT0: 'Battery' }, undefined],
  ])('reads the power supplies of Linux: %s', async (_what, supplies, expected) => {
    const folder = folders.create('power');
    for (const [name, supply] of Object.entries(supplies)) {
      const [type = '', online] = supply.split(' ');
      writeText(join(folder, name, 'type'), `${type}\n`);
      if (online !== undefined) {
        writeText(join(folder, name, 'online'), `${online}\n`);
      }
    }

    expect(await isOnMainsPower(new ScriptedRunner(), 'linux', folder)).toBe(expected);
  });

  it('takes a machine without that folder for one without a battery', async () => {
    const folder = join(folders.create('power'), 'missing');

    expect(await isOnMainsPower(new ScriptedRunner(), 'linux', folder)).toBe(true);
  });
});
