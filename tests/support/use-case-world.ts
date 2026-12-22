import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import {
  FIXABLE_ISSUE_TYPES,
  safeIssuePolicy,
} from '../../src/domain/policies/issue-specification.ts';
import { branchFor } from '../../src/domain/policies/branch-policy.ts';
import { SPEND_EVENT } from '../../src/domain/policies/budget.ts';
import { FixLimits } from '../../src/domain/policies/fix-limits.ts';
import { NoGamingPolicy } from '../../src/domain/policies/no-gaming-policy.ts';
import { FixTask } from '../../src/domain/model/fix-task.ts';
import { FixIssue, type FixIssueOptions } from '../../src/application/use-cases/fix-issue.ts';
import { VerifyFix, type VerifyFixOptions } from '../../src/application/use-cases/verify-fix.ts';
import type { GateAnalysis } from '../../src/domain/policies/gate-result.ts';
import { BuildNightSummary } from '../../src/application/use-cases/build-night-summary.ts';
import { BuildReport } from '../../src/application/use-cases/build-report.ts';
import {
  ListCandidates,
  type ListCandidatesOptions,
} from '../../src/application/use-cases/list-candidates.ts';
import { EscalateTask } from '../../src/application/use-cases/escalate-task.ts';
import { PublishReport } from '../../src/application/use-cases/publish-report.ts';
import { QueueTask, type QueueTaskOptions } from '../../src/application/use-cases/queue-task.ts';
import {
  ScoutIssues,
  type ScoutIssuesOptions,
} from '../../src/application/use-cases/scout-issues.ts';
import { NOW, anIssue } from './domain.ts';
import { FakeCodeFixer } from './fakes/fake-code-fixer.ts';
import { FakeIssueSource } from './fakes/fake-issue-source.ts';
import { FakePullRequestHost } from './fakes/fake-pull-request-host.ts';
import { FakeQualityGate } from './fakes/fake-quality-gate.ts';
import { FakeReportPublisher } from './fakes/fake-report-publisher.ts';
import { FakeServiceHealth } from './fakes/fake-service-health.ts';
import { DEFAULT_COUNTS, FakeTestRunner } from './fakes/fake-test-runner.ts';
import { FakeWorkspace } from './fakes/fake-workspace.ts';
import { FixedClock } from './fakes/fixed-clock.ts';
import { InMemoryHandedOverIssues } from './fakes/in-memory-handed-over-issues.ts';
import { InMemoryRunLog } from './fakes/in-memory-run-log.ts';
import { InMemoryTaskLedger } from './fakes/in-memory-task-ledger.ts';
import { InMemoryTestBaselines } from './fakes/in-memory-test-baselines.ts';
import { CREW } from './report.ts';

// Every fake a use case can need, wired together, plus factories for the use cases with the
// defaults the tests assume. Tests override only the options they are about.

export const APP = 'src/main/java/App.java';
export const APP_SOURCE =
  'public class App {\n  static int twice(int x) {\n    return 2 * x;\n  }\n}\n';
export const APP_FIXED =
  'public class App {\n  private App() {}\n\n  static int twice(int x) {\n    return 2 * x;\n  }\n}\n';

const DEFAULT_FILES: Readonly<Record<string, string>> = { [APP]: APP_SOURCE };

export const RULES = ['java:S1118', 'java:S1481', 'java:S106'];

export interface World {
  readonly clock: FixedClock;
  readonly runLog: InMemoryRunLog;
  readonly ledger: InMemoryTaskLedger;
  readonly issueSource: FakeIssueSource;
  readonly workspace: FakeWorkspace;
  readonly fixer: FakeCodeFixer;
  readonly testRunner: FakeTestRunner;
  readonly testBaselines: InMemoryTestBaselines;
  readonly pullRequests: FakePullRequestHost;
  readonly gate: FakeQualityGate;
  readonly publisher: FakeReportPublisher;
  /** What every night of this world has handed over. */
  readonly handedOver: InMemoryHandedOverIssues;
  readonly health: FakeServiceHealth;
  readonly random: () => number;
}

export function aWorld(files = DEFAULT_FILES): World {
  const clock = new FixedClock();
  const workspace = new FakeWorkspace({ defaultBranch: 'main', files });
  return {
    clock,
    runLog: new InMemoryRunLog(clock),
    ledger: new InMemoryTaskLedger(),
    issueSource: new FakeIssueSource(),
    workspace,
    fixer: new FakeCodeFixer(workspace),
    testRunner: new FakeTestRunner(),
    testBaselines: new InMemoryTestBaselines({ [workspace.baseSha]: DEFAULT_COUNTS }),
    pullRequests: new FakePullRequestHost((branch) => workspace.remoteSha(branch)),
    gate: new FakeQualityGate(),
    publisher: new FakeReportPublisher(),
    handedOver: new InMemoryHandedOverIssues(),
    health: new FakeServiceHealth(clock),
    random: () => 0.5,
  };
}

/** A safe issue the default policy accepts, on App.java. */
export function aSafeIssue(key = 'AX-1', overrides: Partial<SonarIssue> = {}): SonarIssue {
  return anIssue({ key, rule: 'java:S1118', component: APP, ...overrides });
}

export const SCOUT_DEFAULTS: ScoutIssuesOptions = {
  policy: safeIssuePolicy({
    allowedRules: RULES,
    allowedTypes: FIXABLE_ISSUE_TYPES,
    maxSeverity: 'MAJOR',
    maxEffortMinutes: 30,
    excludedPaths: ['gen'],
  }),
  maxTasksPerNight: 10,
  maxTasksPerScout: 10,
  maxAttemptsPerTask: 2,
  maxRunUsd: 2,
};

export function scoutIssues(world: World, options: Partial<ScoutIssuesOptions> = {}): ScoutIssues {
  return new ScoutIssues(world, { ...SCOUT_DEFAULTS, ...options });
}

export function listCandidates(
  world: World,
  options: Partial<ListCandidatesOptions> = {},
): ListCandidates {
  return new ListCandidates(world, { ...SCOUT_DEFAULTS, ...options });
}

/** The use case behind the tool `queue_task`. To put a task straight in the ledger, use `queueTask`. */
export function queueing(world: World, options: Partial<QueueTaskOptions> = {}): QueueTask {
  return new QueueTask(world, { ...SCOUT_DEFAULTS, maxUntrustedTextChars: 200, ...options });
}

/** Begins a new Scout round, as the shift does: tasks queued before it no longer count against its cap. */
export async function startRound(world: World): Promise<void> {
  const tasksBefore = (await world.ledger.all()).length;
  await world.runLog.append({ level: 'info', event: 'scout.started', data: { tasksBefore } });
}

export const FIX_DEFAULTS: FixIssueOptions = {
  fixLimits: new FixLimits({ maxFiles: 3, maxLines: 40, excludedPaths: ['gen'] }),
  noGaming: new NoGamingPolicy(),
  maxRunUsd: 2,
  maxUntrustedTextChars: 200,
};

export function fixIssue(world: World, options: Partial<FixIssueOptions> = {}): FixIssue {
  return new FixIssue(world, { ...FIX_DEFAULTS, ...options });
}

export const VERIFY_DEFAULTS: VerifyFixOptions = {
  defaultBranch: 'main',
  project: { baseUrl: 'https://sonarcloud.io', projectKey: 'example_target' },
  gateTimeoutMinutes: 10,
  autoMerge: false,
  dryRun: false,
  maxUntrustedTextChars: 200,
};

export function verifyFix(world: World, options: Partial<VerifyFixOptions> = {}): VerifyFix {
  return new VerifyFix(world, { ...VERIFY_DEFAULTS, ...options });
}

export function escalateTask(world: World): EscalateTask {
  return new EscalateTask(world, { maxUntrustedTextChars: 200 });
}

export function buildNightSummary(world: World): BuildNightSummary {
  return new BuildNightSummary(world);
}

export function buildReport(world: World): BuildReport {
  const options = { crew: CREW, noGaming: new NoGamingPolicy() };
  return new BuildReport(world, buildNightSummary(world), options);
}

export function publishReport(world: World): PublishReport {
  return new PublishReport(world, buildReport(world));
}

/** Queues AX-1 and commits a clean fix for it; returns the commit SHA. */
export async function fixedTask(world: World): Promise<string> {
  await queueTask(world);
  world.fixer.willRun({ edits: { [APP]: APP_FIXED } });
  const result = await fixIssue(world).execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
  if (result.commitSha === undefined) {
    throw new Error('The fix did not commit');
  }
  return result.commitSha;
}

/** A finished analysis of `sha`. */
export function analysis(sha: string, status: 'PASSED' | 'FAILED' = 'PASSED'): GateAnalysis {
  const failedConditions =
    status === 'FAILED' ? [{ metric: 'new_coverage', actual: '50.0', threshold: '80' }] : [];
  return { sha, status, failedConditions };
}

/** Saves a new QUEUED task for a safe issue and returns it. */
export async function queueTask(world: World, key = 'AX-1', maxAttempts = 2): Promise<FixTask> {
  const task = FixTask.queue(aSafeIssue(key), { maxAttempts, now: NOW });
  await world.ledger.save(task);
  return task;
}

/** Leaves the branch of an issue on the remote, as an earlier night did. */
export async function pushedEarlier(world: World, key: string): Promise<void> {
  const task = FixTask.queue(aSafeIssue(key), { maxAttempts: 2, now: NOW });
  await world.workspace.prepareBranch(task);
  world.workspace.edit({ [APP]: APP_FIXED });
  await world.workspace.commitFix(task, 'fix: from an earlier night');
  await world.workspace.publish(task);
}

/** Leaves an open pull request for an issue, as an earlier night did. */
export async function openedEarlier(world: World, key: string): Promise<void> {
  const text = { title: 'fix: from an earlier night', body: '' };
  await world.pullRequests.findOrOpen({ branch: branchFor(key), base: 'main', ...text });
}

/** Logs a paid call, as the fixer and the agents will. */
export async function spend(world: World, id: string, usd: number, coveredUsd = 0): Promise<void> {
  await world.runLog.append({ level: 'info', event: SPEND_EVENT, data: { id, usd, coveredUsd } });
}
