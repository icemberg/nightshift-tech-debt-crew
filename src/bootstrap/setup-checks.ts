import { isAicreditsModel } from '../config/models.ts';
import type { Config, TestSandbox } from '../config/schema.ts';
import { DockerCli } from '../infrastructure/build/docker-cli.ts';
import { localRepositoryArgs } from '../infrastructure/build/maven-test-runner.ts';
import { GhCli } from '../infrastructure/github/gh-cli.ts';
import { aicreditsBalanceCheck } from '../infrastructure/setup/aicredits-balance-check.ts';
import { dockerChecks } from '../infrastructure/setup/docker-checks.ts';
import { writableFolderCheck } from '../infrastructure/setup/folder-check.ts';
import type { ServiceProbe } from '../infrastructure/setup/probed-service-health.ts';
import type { SetupCheck } from '../infrastructure/setup/setup-check.ts';
import { sonarProjectCheck } from '../infrastructure/setup/sonar-project-check.ts';
import { targetRepoCheck } from '../infrastructure/setup/target-repo-check.ts';
import { ghLoginCheck, toolCheck } from '../infrastructure/setup/tool-checks.ts';
import { createHttp } from './container.ts';
import { crewAgents, sonarConnection } from './options.ts';
import type { Platform } from './platform.ts';

// What a night needs of the machine and the settings, checked one by one.

/** The checks that need no other settings. Maven on this machine is used only without the sandbox. */
export function toolChecks(
  platform: Platform,
  sandbox: TestSandbox,
  mavenRepoLocal?: string,
): readonly SetupCheck[] {
  const { runner } = platform;
  return [
    toolCheck(runner, 'tirion'),
    toolCheck(runner, 'git'),
    ghLoginCheck(runner),
    ...(sandbox === 'local'
      ? [toolCheck(runner, 'mvn', localRepositoryArgs(mavenRepoLocal))]
      : sandboxChecks(platform, sandbox)),
  ];
}

/** What the tests need before a night can start: Docker and its image, or nothing without the sandbox. */
export function sandboxChecks({ runner }: Platform, sandbox: TestSandbox): readonly SetupCheck[] {
  return sandbox === 'docker' ? dockerChecks(runner) : [];
}

/** The checks settingsChecks always runs, by name, to say which ones invalid settings held back. */
export const SETTINGS_CHECK_NAMES = [
  'target repository',
  'SonarQube project',
  'task ledger',
  'run logs',
] as const;

export function settingsChecks(config: Config, platform: Platform): readonly SetupCheck[] {
  const { TARGET_REPO_PATH: repoPath, TARGET_REPO_SLUG: repoSlug, MAVEN_REPO_LOCAL } = config;
  return [
    targetRepoCheck(platform.runner, { repoPath, repoSlug }),
    sonarProjectCheck(createHttp(platform.clock), sonarConnection(config, platform.sonarUrl)),
    writableFolderCheck('task ledger', config.STATE_DIR),
    writableFolderCheck('run logs', config.RUNS_DIR),
    ...(MAVEN_REPO_LOCAL === undefined
      ? []
      : [writableFolderCheck('Maven repository', MAVEN_REPO_LOCAL)]),
    ...balanceChecks(config, platform),
  ];
}

/** One cheap question to each service a shift needs, mostly the ones doctor asks. */
export function serviceProbes(config: Config, platform: Platform): readonly ServiceProbe[] {
  const { runner, clock } = platform;
  const sonar = sonarProjectCheck(createHttp(clock), sonarConnection(config, platform.sonarUrl));
  const docker = new DockerCli(runner);
  // Not `gh auth status`: without a network it says that the token is invalid.
  const gh = new GhCli(runner);
  return [
    { service: 'github', ask: () => gh.output(['api', 'rate_limit']) },
    { service: 'sonarqube', ask: sonar.run },
    ...balanceChecks(config, platform).map(({ run }): ServiceProbe => ({
      service: 'aicredits',
      ask: run,
    })),
    ...(config.TEST_SANDBOX === 'docker'
      ? [{ service: 'docker', ask: () => docker.serverVersion() } as const]
      : []),
  ];
}

/** Only when an agent uses aicredits: nobody else needs its wallet. */
function balanceChecks(config: Config, platform: Platform): readonly SetupCheck[] {
  const { AICREDITS_API_KEY: apiKey } = config;
  const inUse = [...crewAgents(config).values()].some(({ model }) => isAicreditsModel(model));
  return apiKey === undefined || !inUse
    ? []
    : [
        aicreditsBalanceCheck(createHttp(platform.clock), {
          baseUrl: platform.aicreditsUrl,
          apiKey,
        }),
      ];
}
