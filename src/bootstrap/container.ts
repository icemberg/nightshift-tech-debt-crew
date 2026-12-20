import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BuildNightSummary } from '../application/use-cases/build-night-summary.ts';
import {
  FixIssue,
  type FixIssueOptions,
  type FixIssuePorts,
} from '../application/use-cases/fix-issue.ts';
import { ListCandidates } from '../application/use-cases/list-candidates.ts';
import {
  ScoutIssues,
  type ScoutIssuesOptions,
  type ScoutIssuesPorts,
} from '../application/use-cases/scout-issues.ts';
import {
  VerifyFix,
  type VerifyFixOptions,
  type VerifyFixPorts,
} from '../application/use-cases/verify-fix.ts';
import { SECRET_KEYS, type Config } from '../config/schema.ts';
import { FixLimits } from '../domain/policies/fix-limits.ts';
import { safeIssuePolicy } from '../domain/policies/issue-specification.ts';
import { NoGamingPolicy } from '../domain/policies/no-gaming-policy.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { CodeFixer } from '../domain/ports/code-fixer.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import { localRepositoryArgs, MavenTestRunner } from '../infrastructure/build/maven-test-runner.ts';
import { SystemClock } from '../infrastructure/clock/system-clock.ts';
import { GitCliWorkspace } from '../infrastructure/git/git-cli-workspace.ts';
import { GhCliPullRequestHost } from '../infrastructure/github/gh-cli-pull-request-host.ts';
import { FetchHttpClient } from '../infrastructure/http/fetch-http-client.ts';
import type { HttpClient } from '../infrastructure/http/http-client.ts';
import { RetryingHttpClient } from '../infrastructure/http/retrying-http-client.ts';
import { JsonlRunLog } from '../infrastructure/logging/jsonl-run-log.ts';
import { SecretRedactor } from '../infrastructure/logging/secret-redactor.ts';
import { FileTaskLedger } from '../infrastructure/persistence/file-task-ledger.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { ProcessRunner, type CommandRunner } from '../infrastructure/process/process-runner.ts';
import { writableFolderCheck } from '../infrastructure/setup/folder-check.ts';
import type { SetupCheck } from '../infrastructure/setup/setup-check.ts';
import { sonarProjectCheck } from '../infrastructure/setup/sonar-project-check.ts';
import { targetRepoCheck } from '../infrastructure/setup/target-repo-check.ts';
import { ghLoginCheck, toolCheck } from '../infrastructure/setup/tool-checks.ts';
import { SonarCloudIssueSource } from '../infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { SONAR_CLOUD_URL, type SonarConnection } from '../infrastructure/sonar/sonar-connection.ts';
import { TirionCliCodeFixer } from '../infrastructure/tirion/tirion-cli-code-fixer.ts';

// The composition root (ARCHITECTURE.md §12): the only place that builds adapters and turns settings
// into the options of the use cases.

const FIX_INSTRUCTIONS = new URL('../agents/prompts/tirion-fix.md', import.meta.url);

/** What the crew needs of the machine it runs on. It works without valid settings. */
export interface Platform {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  /** SonarQube Cloud, or a stub server in tests. */
  readonly sonarUrl: string;
}

/** The real machine. Its runner can also stop everything it started. */
export function createPlatform(env: Environment): Platform & { readonly runner: ProcessRunner } {
  return Object.freeze({
    runner: new ProcessRunner({ env }),
    clock: new SystemClock(),
    sonarUrl: SONAR_CLOUD_URL,
  });
}

type CrewPorts = ScoutIssuesPorts & FixIssuePorts & VerifyFixPorts;

export interface Crew extends Pick<CrewPorts, 'ledger' | 'runLog'> {
  readonly listCandidates: ListCandidates;
  readonly scoutIssues: ScoutIssues;
  readonly fixIssue: FixIssue;
  readonly verifyFix: VerifyFix;
  readonly buildNightSummary: BuildNightSummary;
}

/** The use cases for one night (`nightDate`), which has its own ledger and its own run log. */
export function createCrew(config: Config, platform: Platform, night: string): Crew {
  const ports = createPorts(config, platform, night);
  const scouting = scoutOptions(config);
  return Object.freeze({
    ledger: ports.ledger,
    runLog: ports.runLog,
    listCandidates: new ListCandidates(ports, scouting),
    scoutIssues: new ScoutIssues(ports, scouting),
    fixIssue: new FixIssue(ports, fixOptions(config)),
    verifyFix: new VerifyFix(ports, verifyOptions(config)),
    buildNightSummary: new BuildNightSummary(ports),
  });
}

function createPorts(config: Config, platform: Platform, night: string): CrewPorts {
  const { runner, clock } = platform;
  const { TARGET_REPO_PATH: repoPath, TARGET_REPO_SLUG: repoSlug } = config;
  const runLog = new JsonlRunLog({
    path: join(config.RUNS_DIR, night, 'events.jsonl'),
    clock,
    secrets: secretsIn(config),
  });
  const http = createHttp(clock);
  const sonar = sonarConnection(config, platform);
  return {
    clock,
    random: Math.random,
    runLog,
    ledger: new FileTaskLedger(join(config.STATE_DIR, night, 'ledger.json'), clock),
    issueSource: new SonarCloudIssueSource(http, sonar),
    gate: new SonarCloudQualityGate(http, sonar),
    workspace: new GitCliWorkspace(runner, {
      repoPath,
      defaultBranch: config.TARGET_DEFAULT_BRANCH,
    }),
    fixer: createFixer(config, runner, runLog),
    testRunner: new MavenTestRunner(runner, { repoPath, localRepository: config.MAVEN_REPO_LOCAL }),
    pullRequests: new GhCliPullRequestHost(runner, { repoSlug }),
  };
}

function createFixer(config: Config, runner: CommandRunner, runLog: RunLog): CodeFixer {
  return new TirionCliCodeFixer(runner, runLog, {
    repoPath: config.TARGET_REPO_PATH,
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path inside this repo
    instructions: readFileSync(FIX_INSTRUCTIONS, 'utf8'),
    timeoutSeconds: config.TIRION_TIMEOUT_SECONDS,
    maxModelRequests: config.TIRION_MAX_MODEL_REQUESTS,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
    providerProfile: config.FIXER_TIRION_PROFILE,
    model: config.FIXER_TIRION_MODEL,
  });
}

function createHttp(clock: Clock): HttpClient {
  return new RetryingHttpClient(new FetchHttpClient(), { clock, random: Math.random });
}

function sonarConnection(config: Config, platform: Platform): SonarConnection {
  return {
    baseUrl: platform.sonarUrl,
    token: config.SONAR_TOKEN,
    organization: config.SONAR_ORGANIZATION,
    projectKey: config.SONAR_PROJECT_KEY,
  };
}

export function scoutOptions(config: Config): ScoutIssuesOptions {
  return {
    policy: safeIssuePolicy({
      allowedRules: config.ALLOWED_RULES,
      allowedTypes: config.ALLOWED_TYPES,
      maxSeverity: config.MAX_SEVERITY,
      maxEffortMinutes: config.MAX_EFFORT_MINUTES,
      excludedPaths: config.EXCLUDED_PATHS,
    }),
    maxTasksPerNight: config.MAX_TASKS_PER_NIGHT,
    maxAttemptsPerTask: config.MAX_ATTEMPTS_PER_TASK,
    maxRunUsd: config.MAX_RUN_USD,
  };
}

export function fixOptions(config: Config): FixIssueOptions {
  return {
    fixLimits: new FixLimits({
      maxFiles: config.MAX_FILES_PER_FIX,
      maxLines: config.MAX_LINES_PER_FIX,
      excludedPaths: config.EXCLUDED_PATHS,
    }),
    noGaming: new NoGamingPolicy(),
    maxRunUsd: config.MAX_RUN_USD,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
  };
}

export function verifyOptions(config: Config): VerifyFixOptions {
  return {
    defaultBranch: config.TARGET_DEFAULT_BRANCH,
    gateTimeoutMinutes: config.GATE_TIMEOUT_MINUTES,
    autoMerge: config.AUTO_MERGE,
    dryRun: false,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
  };
}

/** The checks that need no settings. */
export function toolChecks({ runner }: Platform, mavenRepoLocal?: string): readonly SetupCheck[] {
  return [
    toolCheck(runner, 'tirion'),
    toolCheck(runner, 'git'),
    ghLoginCheck(runner),
    toolCheck(runner, 'mvn', localRepositoryArgs(mavenRepoLocal)),
  ];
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
    sonarProjectCheck(createHttp(platform.clock), sonarConnection(config, platform)),
    writableFolderCheck('task ledger', config.STATE_DIR),
    writableFolderCheck('run logs', config.RUNS_DIR),
    ...(MAVEN_REPO_LOCAL === undefined
      ? []
      : [writableFolderCheck('Maven repository', MAVEN_REPO_LOCAL)]),
  ];
}

/** Removes the crew's secrets from text. Takes the environment, so it works with invalid settings. */
export function createRedactor(env: Environment): SecretRedactor {
  return new SecretRedactor(secretsIn(env));
}

function secretsIn(settings: object): readonly string[] {
  const names: ReadonlySet<string> = new Set(SECRET_KEYS);
  return Object.entries(settings).flatMap(([name, value]: [string, unknown]) =>
    names.has(name) && typeof value === 'string' ? [value.trim()] : [],
  );
}
