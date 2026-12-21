import { describe, expect, it } from 'vitest';

import { withDockerDesktop } from '../../../src/infrastructure/process/docker-desktop.ts';

const FOLDER = 'C:\\Program Files\\Docker\\Docker\\resources\\bin';

describe('withDockerDesktop', () => {
  it.each([
    ['Path', { Path: 'C:\\tools', ProgramFiles: 'C:\\Program Files' }],
    ['PATH', { PATH: 'C:\\tools', PROGRAMFILES: 'C:\\Program Files' }],
  ])('adds its folder last to %s on Windows, so it shadows no other tool', (name, env) => {
    expect(withDockerDesktop(env, 'win32')).toEqual({ ...env, [name]: `C:\\tools;${FOLDER}` });
  });

  it('works without a PATH', () => {
    const env = { PROGRAMFILES: 'C:\\Program Files' };

    expect(withDockerDesktop(env, 'win32')).toEqual({ ...env, PATH: FOLDER });
  });

  it.each([
    ['on Linux', { PATH: '/usr/bin', PROGRAMFILES: 'C:\\Program Files' }, 'linux'],
    ['without a program folder', { PATH: 'C:\\tools' }, 'win32'],
  ] as const)('changes nothing %s', (_what, env, platform) => {
    expect(withDockerDesktop(env, platform)).toEqual(env);
  });
});
