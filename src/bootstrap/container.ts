import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createVendorModel } from '../agents/vendor-model.ts';
import { rateLimitWaiter, type WaitAsAsked } from '../application/rate-limits.ts';
import { BuildNightSummary } from '../application/use-cases/build-night-summary.ts';
import { DescribeFix } from '../application/use-cases/describe-fix.ts';
import { DescribePullRequests } from '../application/use-cases/describe-pull-requests.ts';
import { EscalateTask } from '../application/use-cases/escalate-task.ts';
import { FixIssue, type FixIssuePorts } from '../application/use-cases/fix-issue.ts';
import { ListCandidates } from '../application/use-cases/list-candidates.ts';
import { PublishReport, type PublishReportPorts } from '../application/use-cases/publish-report.ts';
import { QueueTask } from '../application/use-cases/queue-task.ts';
import { ScoutIssues, type ScoutIssuesPorts } from '../application/use-cases/scout-issues.ts';
import { VerifyFix, type VerifyFixPorts } from '../application/use-cases/verify-fix.ts';
import { AICREDITS_URL } from '../config/models.ts';
import type { Config } from '../config/schema.ts';
import { PermanentError } from '../domain/errors.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { CodeFixer } from '../domain/ports/code-fixer.ts';
import type { ReportPublisher } from '../domain/ports/report-publisher.ts';
import type { RunLog } from '../domain/ports/run-log.ts';
import type { ServiceHealth } from '../domain/ports/service-health.ts';
import type { FixerRuns, ShiftLock } from '../domain/ports/shift-lock.ts';
import type { TestRunner } from '../domain/ports/test-runner.ts';
import { WindowsTask } from '../infrastructure/autostart/windows-task.ts';
import { CheckoutTestRunner } from '../infrastructure/build/checkout-test-runner.ts';
import { DockerMavenTestRunner } from '../infrastructure/build/docker-maven-test-runner.ts';
import { containerName } from '../infrastructure/build/docker-sandbox.ts';
import { MavenPrefetch } from '../infrastructure/build/maven-prefetch.ts';
import { MavenTestRunner } from '../infrastructure/build/maven-test-runner.ts';
import { SystemClock } from '../infrastructure/clock/system-clock.ts';
import { GitCliWorkspace } from '../infrastructure/git/git-cli-workspace.ts';
import { GitSettingsNote } from '../infrastructure/git/git-settings-note.ts';
import { GhCliPullRequestHost } from '../infrastructure/github/gh-cli-pull-request-host.ts';
import { FetchHttpClient } from '../infrastructure/http/fetch-http-client.ts';
import type { HttpClient } from '../infrastructure/http/http-client.ts';
import { RateLimitedHttpClient } from '../infrastructure/http/rate-limited-http-client.ts';
import { FileShiftLock } from '../infrastructure/lock/file-shift-lock.ts';
import { JsonlRunLog } from '../infrastructure/logging/jsonl-run-log.ts';
import { FileTaskLedger } from '../infrastructure/persistence/file-task-ledger.ts';
import { FileTestBaselines } from '../infrastructure/persistence/file-test-baselines.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { withDockerDesktop } from '../infrastructure/process/docker-desktop.ts';
import { ProcessRunner, type CommandRunner } from '../infrastructure/process/process-runner.ts';
import { MarkdownReportPublisher } from '../infrastructure/report/markdown-report-publisher.ts';
import { isOnMainsPower } from '../infrastructure/setup/mains-power.ts';
import {
  ProbedServiceHealth,
  type ServiceProbe,
} from '../infrastructure/setup/probed-service-health.ts';
import { SonarCloudIssueSource } from '../infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { SONAR_CLOUD_URL } from '../infrastructure/sonar/sonar-connection.ts';
import { TirionCliCodeFixer } from '../infrastructure/tirion/tirion-cli-code-fixer.ts';
import {
  createRedactor,
  crewLines,
  fixOptions,
  scoutOptions,
  secretsIn,
  sonarConnection,
  verifyOptions,
} from './options.ts';
import { thisProgram, type Platform } from './platform.ts';
import { ShutDown } from './shut-down.ts';

// The composition root (ARCHITECTURE.md §12): the only place that builds adapters.

const FIX_INSTRUCTIONS = new URL('../agents/prompts/tirion-fix.md', import.meta.url);

/** The real machine. */
export function createPlatform(env: Environment): Platform {
  const runner = new ProcessRunner({ env: withDockerDesktop(env) });
  return Object.freeze({
    runner,
    shutDown: new ShutDown(
      (signal) => runner.stopAll(signal),
      (code) => {
        process.exit(code);
      },
    ),
    isOnMainsPower: () => isOnMainsPower(runner),
    program: thisProgram(),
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
  readonly describeFix: DescribeFix;
  readonly describePullRequests: DescribePullRequests;
  readonly verifyFix: VerifyFix;
  readonly buildNightSummary: BuildNightSummary;
  readonly publishReport: PublishReport;
}

export interface CrewOptions {
  readonly dryRun?: boolean;
  /** SHIFT_END_TIME of a running shift, up to which rate limits are waited out. Other commands do not wait. */
  readonly endsAt?: Date;
  /** Where a running shift notes the runs of its fixer. */
  readonly fixerRuns?: FixerRuns;
}

/**
 * The use cases for one night, which has its own ledger and its own run log. `night` names their folders:
 * `nightDate`, or another name for a dry run. A dry run never pushes and opens no pull request.
 */
export function createCrew(
  config: Config,
  platform: Platform,
  night: string,
  options: CrewOptions = {},
): Crew {
  const { dryRun = false } = options;
  const ports = createPorts(config, platform, night, options);
  const scouting = scoutOptions(config);
  const { MAX_UNTRUSTED_TEXT_CHARS: maxUntrustedTextChars } = config;
  const buildNightSummary = new BuildNightSummary(ports);
  const fixing = fixOptions(config);
  const verifying = verifyOptions(config, platform.sonarUrl, dryRun);
  return Object.freeze({
    ledger: ports.ledger,
    runLog: ports.runLog,
    listCandidates: new ListCandidates(ports, scouting),
    scoutIssues: new ScoutIssues(ports, scouting),
    queueTask: new QueueTask(ports, { ...scouting, maxUntrustedTextChars }),
    escalateTask: new EscalateTask(ports, { maxUntrustedTextChars }),
    fixIssue: new FixIssue(ports, fixing),
    describeFix: new DescribeFix(ports),
    verifyFix: new VerifyFix(ports, verifying),
    describePullRequests: new DescribePullRequests(ports, { ...fixing, ...verifying }),
    buildNightSummary,
    publishReport: new PublishReport(ports, buildNightSummary),
  });
}

function createPorts(
  config: Config,
  platform: Platform,
  night: string,
  { endsAt, fixerRuns }: CrewOptions,
): CrewPorts {
  const { runner, clock } = platform;
  const runLog = createRunLog(config, platform, night);
  const waitAsAsked = endsAt === undefined ? undefined : rateLimitWaiter({ clock, runLog, endsAt });
  return {
    ...createRemotePorts(config, platform, waitAsAsked),
    clock,
    runLog,
    ledger: new FileTaskLedger(join(config.STATE_DIR, night, 'ledger.json'), clock),
    workspace: new GitCliWorkspace(runner, {
      repoPath: config.TARGET_REPO_PATH,
      defaultBranch: config.TARGET_DEFAULT_BRANCH,
      settingsNote: createSettingsNote(config, platform),
    }),
    fixer: createFixer(config, runner, runLog, fixerRuns),
    testRunner: createTestRunner(config, runner),
    testBaselines: new FileTestBaselines(join(config.STATE_DIR, 'test-baselines'), clock),
    publisher: createPublisher(config, clock, night),
  };
}

export function createRunLog(config: Config, { clock }: Platform, night: string): RunLog {
  const path = join(config.RUNS_DIR, night, 'events.jsonl');
  return new JsonlRunLog({ path, clock, secrets: secretsIn(config) });
}

/** One lock for every night and dry run of a STATE_DIR: they all change the same target. */
export function createShiftLock(config: Config, { clock }: Platform): ShiftLock {
  const containers =
    config.TEST_SANDBOX === 'local' ? [] : [containerName('tests', config.TARGET_REPO_PATH)];
  return new FileShiftLock({ path: join(config.STATE_DIR, 'shift.lock'), containers, clock });
}

/** One note for each target, so that it is never put back into another one. */
export function createSettingsNote(config: Config, { clock }: Platform): GitSettingsNote {
  const { STATE_DIR, TARGET_REPO_PATH: repoPath } = config;
  const id = createHash('sha256').update(repoPath).digest('hex').slice(0, 12);
  return new GitSettingsNote(join(STATE_DIR, `git-settings-${id}.json`), repoPath, clock);
}

export function createWindowsTask({ runner, program }: Platform): WindowsTask {
  return new WindowsTask(runner, program);
}

/** The services that may limit how often they are asked. They wait as asked only when given a waiter. */
function createRemotePorts(
  config: Config,
  platform: Platform,
  waitAsAsked: WaitAsAsked | undefined,
): Pick<CrewPorts, 'issueSource' | 'gate' | 'pullRequests'> {
  const { runner, clock } = platform;
  const direct = createHttp(clock);
  const http = waitAsAsked === undefined ? direct : new RateLimitedHttpClient(direct, waitAsAsked);
  const sonar = sonarConnection(config, platform.sonarUrl);
  return {
    issueSource: new SonarCloudIssueSource(http, sonar),
    gate: new SonarCloudQualityGate(http, sonar),
    pullRequests: new GhCliPullRequestHost(runner, {
      repoSlug: config.TARGET_REPO_SLUG,
      waitAsAsked,
      now: () => clock.now(),
    }),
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
    redactor: createRedactor(config),
    crew: crewLines(config),
  });
}

function createFixer(
  config: Config,
  runner: CommandRunner,
  runLog: RunLog,
  fixerRuns: FixerRuns | undefined,
): CodeFixer {
  return new TirionCliCodeFixer(runner, runLog, {
    fixerRuns,
    repoPath: config.TARGET_REPO_PATH,
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path inside this repo
    instructions: readFileSync(FIX_INSTRUCTIONS, 'utf8'),
    timeoutSeconds: config.TIRION_TIMEOUT_SECONDS,
    maxModelRequests: config.TIRION_MAX_MODEL_REQUESTS,
    maxUsdPerRequest: config.TIRION_MAX_USD_PER_REQUEST,
    maxRunUsd: config.MAX_RUN_USD,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
    providerProfile: config.FIXER_TIRION_PROFILE,
    model: config.FIXER_TIRION_MODEL,
  });
}

export function createHttp(clock: Clock): HttpClient {
  return new FetchHttpClient({ now: () => clock.now() });
}

/** Tells an outage from a failure of the crew's own work. */
export function createServiceHealth(probes: readonly ServiceProbe[]): ServiceHealth {
  return new ProbedServiceHealth(probes);
}
