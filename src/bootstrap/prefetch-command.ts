import { loadConfig } from '../config/schema.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { createPrefetch } from './container.ts';
import type { CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import type { Announce } from './shift-command.ts';

/** Fetches what the test sandbox needs, because the sandbox itself has no network. */
export async function prefetchCommand(
  env: Environment,
  platform: Platform,
  announce: Announce,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const prefetch = createPrefetch(config, platform);
  if (prefetch === undefined) {
    const line = 'Nothing to fetch: with TEST_SANDBOX=local the tests run without the sandbox';
    return { lines: [line], exitCode: 0 };
  }
  announce(['Fetching the image and the Maven files of the target; this can take several minutes']);
  await prefetch.run();
  const folder = config.MAVEN_REPO_LOCAL ?? '';
  return {
    lines: [`Ready: the image and ${folder} hold what the tests need offline`],
    exitCode: 0,
  };
}
