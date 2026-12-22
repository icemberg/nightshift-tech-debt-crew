import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createVendorModel, type ModelFactory } from '../agents/vendor-model.ts';
import { BuildNightSummary } from '../application/use-cases/build-night-summary.ts';
import { EscalateTask } from '../application/use-cases/escalate-task.ts';
import { FixIssue, type FixIssuePorts } from '../application/use-cases/fix-issue.ts';
import { ListCandidates } from '../application/use-cases/list-candidates.ts';
import { PublishReport, type PublishReportPorts } from '../application/use-cases/publish-report.ts';
import { QueueTask } from '../application/use-cases/queue-task.ts';
import { ScoutIssues, type ScoutIssuesPorts } from '../application/use-cases/scout-issues.ts';
import { VerifyFix, type VerifyFixPorts } from '../application/use-cases/verify-fix.ts';
import { AICREDITS_URL, isAicreditsModel } from '../config/models.ts';
import { SECRET_KEYS, type Config, type TestSandbox } from '../config/schema.ts';
import { PermanentError } from '../domain/errors.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { CodeFixer } from '../domain/ports/code-fixer.ts';
import type { ReportPublisher } from '../domain/ports/report-publisher.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { TestRunner } from '../domain/ports/test-runner.ts';
import { CheckoutTestRunner } from '../infrastructure/build/checkout-test-runner.ts';
import { DockerMavenTestRunner } from '../infrastructure/build/docker-maven-test-runner.ts';
import { MavenPrefetch } from '../infrastructure/build/maven-prefetch.ts';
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
import { FileTestBaselines } from '../infrastructure/persistence/file-test-baselines.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { withDockerDesktop } from '../infrastructure/process/docker-desktop.ts';
import { ProcessRunner, type CommandRunner } from '../infrastructure/process/process-runner.ts';
import { MarkdownReportPublisher } from '../infrastructure/report/markdown-report-publisher.ts';
import { aicreditsBalanceCheck } from '../infrastructure/setup/aicredits-balance-check.ts';
import { dockerChecks } from '../infrastructure/setup/docker-checks.ts';
import { writableFolderCheck } from '../infrastructure/setup/folder-check.ts';
import type { SetupCheck } from '../infrastructure/setup/setup-check.ts';
import { sonarProjectCheck } from '../infrastructure/setup/sonar-project-check.ts';
import { targetRepoCheck } from '../infrastructure/setup/target-repo-check.ts';
import { ghLoginCheck, toolCheck } from '../infrastructure/setup/tool-checks.ts';
import { SonarCloudIssueSource } from '../infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { SONAR_CLOUD_URL, type SonarConnection } from '../infrastructure/sonar/sonar-connection.ts';
import { TirionCliCodeFixer } from '../infrastructure/tirion/tirion-cli-code-fixer.ts';
import { crewAgents, fixOptions, scoutOptions, verifyOptions } from './options.ts';

// The composition root (ARCHITECTURE.md §12): the only place that builds adapters.

const FIX_INSTRUCTIONS = new URL('../agents/prompts/tirion-fix.md', import.meta.url);

/** What the crew needs of the machine it runs on. It works without valid settings. */
export interface Platform {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  /** SonarQube Cloud, or a stub server in tests. */
  readonly sonarUrl: string;
  /** The API of aicredits, or a stub server in tests. */
  readonly aicreditsUrl: string;
  /** The vendor of each model, or a scripted model in tests. */
  readonly createModel: ModelFactory;
  /** Replaces RECOVER_STALE_AFTER_MS, so that a test need not wait a minute after a crash. */
  readonly recoverStaleAfterMs?: number;
}

/** The real machine. Its runner can also stop everything it started. */
export function createPlatform(env: Environment): Platform & { readonly runner: ProcessRunner } {
  return Object.freeze({
    runner: new ProcessRunner({ env: withDockerDesktop(env) }),
    clock: new SystemClock(),
    sonarUrl: SONAR_CLOUD_URL,
    aicreditsUrl: AICREDITS_URL,
    createModel: createVendorModel,
  });
}

type CrewPorts = ScoutIssuesPorts & FixIssuePorts & VerifyFixPorts & PublishReportPorts;

export interface Crew extends Pick<CrewPorts, 'ledger' | 'runLog'> {
  readonly listCandidates: ListCandidates;
  readonly scoutIssues: ScoutIssues;
  readonly queueTask: QueueTask;
  readonly escalateTask: EscalateTask;
  readonly fixIssue: FixIssue;
  readonly verifyFix: VerifyFix;
  readonly buildNightSummary: BuildNightSummary;
  readonly publishReport: PublishReport;
}

/**
 * The use cases for one night, which has its own ledger and its own run log. `night` names their folders:
 * `nightDate`, or another name for a dry run. A dry run never pushes and opens no pull request.
 */
export function createCrew(
  config: Config,
  platform: Platform,
  night: string,
  { dryRun = false }: { readonly dryRun?: boolean } = {},
): Crew {
  const ports = createPorts(config, platform, night);
  const scouting = scoutOptions(config);
  const { MAX_UNTRUSTED_TEXT_CHARS: maxUntrustedTextChars } = config;
  const buildNightSummary = new BuildNightSummary(ports);
  return Object.freeze({
    ledger: ports.ledger,
    runLog: ports.runLog,
    listCandidates: new ListCandidates(ports, scouting),
    scoutIssues: new ScoutIssues(ports, scouting),
    queueTask: new QueueTask(ports, { ...scouting, maxUntrustedTextChars }),
    escalateTask: new EscalateTask(ports, { maxUntrustedTextChars }),
    fixIssue: new FixIssue(ports, fixOptions(config)),
    verifyFix: new VerifyFix(ports, verifyOptions(config, dryRun)),
    buildNightSummary,
    publishReport: new PublishReport(ports, buildNightSummary),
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
    testRunner: createTestRunner(config, runner),
    testBaselines: new FileTestBaselines(join(config.STATE_DIR, 'test-baselines'), clock),
    pullRequests: new GhCliPullRequestHost(runner, { repoSlug }),
    publisher: createPublisher(config, clock, night),
  };
}

function createTestRunner(config: Config, runner: CommandRunner): TestRunner {
  const { TARGET_REPO_PATH: repoPath, MAVEN_REPO_LOCAL: localRepository } = config;
  const tests =
    config.TEST_SANDBOX === 'local'
      ? new MavenTestRunner(runner, { localRepository })
      : new DockerMavenTestRunner(runner, { repoPath, localRepository: sandboxRepository(config) });
  return new CheckoutTestRunner(runner, { repoPath }, tests);
}

/** Fetches what the sandbox needs offline; undefined when the tests run without it. */
export function createPrefetch(
  config: Config,
  { runner }: Platform,
): Pick<MavenPrefetch, 'run'> | undefined {
  return config.TEST_SANDBOX === 'local'
    ? undefined
    : new MavenPrefetch(runner, {
        repoPath: config.TARGET_REPO_PATH,
        defaultBranch: config.TARGET_DEFAULT_BRANCH,
        localRepository: sandboxRepository(config),
      });
}

/** loadConfig requires it with the sandbox. Should it ever be missing, nothing may run outside instead. */
function sandboxRepository({ MAVEN_REPO_LOCAL }: Config): string {
  if (MAVEN_REPO_LOCAL === undefined) {
    throw new PermanentError('CONFIG_INVALID', 'The Docker sandbox needs MAVEN_REPO_LOCAL');
  }
  return MAVEN_REPO_LOCAL;
}

function createPublisher(config: Config, clock: Clock, night: string): ReportPublisher {
  return new MarkdownReportPublisher(clock, {
    folder: join(config.RUNS_DIR, night),
    redactor: new SecretRedactor(secretsIn(config)),
    crew: [...crewAgents(config)].map(
      ([name, { model, prompt }]) => `${name}: ${model}, prompt version ${prompt.version}`,
    ),
  });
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
    sonarProjectCheck(createHttp(platform.clock), sonarConnection(config, platform)),
    writableFolderCheck('task ledger', config.STATE_DIR),
    writableFolderCheck('run logs', config.RUNS_DIR),
    ...(MAVEN_REPO_LOCAL === undefined
      ? []
      : [writableFolderCheck('Maven repository', MAVEN_REPO_LOCAL)]),
    ...balanceChecks(config, platform),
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

/** Removes the crew's secrets from text. Also takes the environment, to work with invalid settings. */
export function createRedactor(settings: Environment | Config): SecretRedactor {
  return new SecretRedactor(secretsIn(settings));
}

function secretsIn(settings: object): readonly string[] {
  const names: ReadonlySet<string> = new Set(SECRET_KEYS);
  return Object.entries(settings).flatMap(([name, value]: [string, unknown]) =>
    names.has(name) && typeof value === 'string' ? [value.trim()] : [],
  );
}
