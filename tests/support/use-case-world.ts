import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import { safeIssuePolicy } from '../../src/domain/policies/issue-specification.ts';
import { SPEND_EVENT } from '../../src/domain/policies/budget.ts';
import {
  ScoutIssues,
  type ScoutIssuesOptions,
} from '../../src/application/use-cases/scout-issues.ts';
import { anIssue } from './domain.ts';
import { FakeCodeFixer } from './fakes/fake-code-fixer.ts';
import { FakeIssueSource } from './fakes/fake-issue-source.ts';
import { FakePullRequestHost } from './fakes/fake-pull-request-host.ts';
import { FakeQualityGate } from './fakes/fake-quality-gate.ts';
import { FakeReportPublisher } from './fakes/fake-report-publisher.ts';
import { FakeTestRunner } from './fakes/fake-test-runner.ts';
import { FakeWorkspace } from './fakes/fake-workspace.ts';
import { FixedClock } from './fakes/fixed-clock.ts';
import { InMemoryRunLog } from './fakes/in-memory-run-log.ts';
import { InMemoryTaskLedger } from './fakes/in-memory-task-ledger.ts';

// Every fake a use case can need, wired together, plus factories for the use cases with the
// defaults the tests assume. Tests override only the options they are about.

export const APP = 'src/main/java/App.java';
export const APP_SOURCE =
  'public class App {\n  static int twice(int x) {\n    return 2 * x;\n  }\n}\n';
export const APP_FIXED =
  'public class App {\n  private App() {}\n\n  static int twice(int x) {\n    return 2 * x;\n  }\n}\n';

export const RULES = ['java:S1118', 'java:S1481', 'java:S106'];

export interface World {
  readonly clock: FixedClock;
  readonly runLog: InMemoryRunLog;
  readonly ledger: InMemoryTaskLedger;
  readonly issueSource: FakeIssueSource;
  readonly workspace: FakeWorkspace;
  readonly fixer: FakeCodeFixer;
  readonly testRunner: FakeTestRunner;
  readonly pullRequests: FakePullRequestHost;
  readonly gate: FakeQualityGate;
  readonly publisher: FakeReportPublisher;
  readonly random: () => number;
}

export function aWorld(files: Readonly<Record<string, string>> = { [APP]: APP_SOURCE }): World {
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
    pullRequests: new FakePullRequestHost(),
    gate: new FakeQualityGate(),
    publisher: new FakeReportPublisher(),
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
    maxSeverity: 'MAJOR',
    maxEffortMinutes: 30,
    excludedPaths: ['gen'],
  }),
  maxTasksPerNight: 10,
  maxAttemptsPerTask: 2,
  maxRunUsd: 2,
};

export function scoutIssues(world: World, options: Partial<ScoutIssuesOptions> = {}): ScoutIssues {
  return new ScoutIssues(world, { ...SCOUT_DEFAULTS, ...options });
}

/** Logs a paid call, as the fixer and the agents will. */
export async function spend(world: World, id: string, usd: number): Promise<void> {
  await world.runLog.append({ level: 'info', event: SPEND_EVENT, data: { id, usd } });
}
