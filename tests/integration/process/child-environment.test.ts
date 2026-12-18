import { describe, expect, it } from 'vitest';

import {
  childEnvironment,
  environmentValue,
} from '../../../src/infrastructure/process/child-environment.ts';

describe('childEnvironment', () => {
  it('passes on only the variables on the allow-list', () => {
    const parent = {
      PATH: '/bin',
      HOME: '/home/me',
      SONAR_TOKEN: 'x',
      GH_TOKEN: 'x',
      EDITOR: 'vi',
    };

    expect(childEnvironment(parent, {}, 'linux')).toEqual({ PATH: '/bin', HOME: '/home/me' });
  });

  it('adds what the caller gives, which wins over the parent', () => {
    const parent = { PATH: '/bin', LANG: 'en' };

    expect(childEnvironment(parent, { LANG: 'C', MARKER: '1' }, 'linux')).toEqual({
      PATH: '/bin',
      LANG: 'C',
      MARKER: '1',
    });
  });

  it('leaves out variables without a value', () => {
    expect(childEnvironment({ PATH: undefined }, { MARKER: undefined }, 'linux')).toEqual({});
  });

  it('ignores the case of names on Windows and keeps one spelling of each', () => {
    const parent = { Path: 'C:\\old', SystemRoot: 'C:\\Windows', sonar_token: 'x' };

    expect(childEnvironment(parent, { PATH: 'C:\\new' }, 'win32')).toEqual({
      PATH: 'C:\\new',
      SystemRoot: 'C:\\Windows',
    });
  });

  it('compares names with case on Linux, where path is not PATH', () => {
    expect(childEnvironment({ path: '/evil', PATH: '/bin' }, {}, 'linux')).toEqual({
      PATH: '/bin',
    });
  });
});

describe('environmentValue', () => {
  it('finds a variable whatever its case', () => {
    expect(environmentValue({ Path: 'C:\\bin' }, 'PATH')).toBe('C:\\bin');
    expect(environmentValue({}, 'PATH')).toBeUndefined();
  });
});
