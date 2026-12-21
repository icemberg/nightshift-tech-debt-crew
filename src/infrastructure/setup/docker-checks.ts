import { PermanentError } from '../../domain/errors.ts';
import { DockerCli } from '../build/docker-cli.ts';
import { SANDBOX_IMAGE } from '../build/docker-sandbox.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import type { SetupCheck } from './setup-check.ts';

/** Docker is running, and has the pinned image for the tests. Downloads nothing. */
export function dockerChecks(runner: CommandRunner): readonly SetupCheck[] {
  const docker = new DockerCli(runner);
  return [
    {
      name: 'docker',
      run: async () => `server ${await docker.serverVersion()} is running`,
    },
    {
      name: 'test image',
      run: async () => {
        if (!(await docker.hasImage(SANDBOX_IMAGE))) {
          const message = 'the pinned image is missing; run: npm start -- prefetch';
          throw new PermanentError('IMAGE_MISSING', message);
        }
        return 'the pinned image is present';
      },
    },
  ];
}
