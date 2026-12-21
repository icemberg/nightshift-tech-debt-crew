import { win32 } from 'node:path';

import { environmentValue, type Environment } from './child-environment.ts';

/**
 * The environment with the folder of Docker Desktop at the end of PATH, since its installer does not always
 * add it. Last, so it shadows no other tool. Changes nothing on other systems.
 */
export function withDockerDesktop(
  env: Environment,
  platform: NodeJS.Platform = process.platform,
): Environment {
  const programFiles = environmentValue(env, 'PROGRAMFILES');
  if (platform !== 'win32' || programFiles === undefined) {
    return env;
  }
  const folder = win32.join(programFiles, 'Docker', 'Docker', 'resources', 'bin');
  const name = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const path = environmentValue(env, 'PATH') ?? '';
  return { ...env, [name]: path === '' ? folder : `${path};${folder}` };
}
