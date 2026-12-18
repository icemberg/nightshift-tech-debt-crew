import {
  ProcessRunner,
  type CommandRunner,
} from '../../src/infrastructure/process/process-runner.ts';
import type { FakeBinaries } from './bin/fake-binaries.ts';

/**
 * The real ProcessRunner with the fakes first on PATH. The fakes' own variables are added to each
 * call, as ProcessRunner passes no unknown variable of the parent on.
 */
export function runnerWith(fakes: FakeBinaries): CommandRunner {
  const runner = new ProcessRunner({ env: process.env });
  return {
    run: (request) => runner.run({ ...request, env: { ...request.env, ...fakes.extraEnv } }),
  };
}
