import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TransientError } from '../../src/domain/errors.ts';
import type { Service } from '../../src/domain/ports/service-health.ts';
import { compareCodeUnits } from '../../src/infrastructure/compare-code-units.ts';
import { FakeCodeFixer } from '../support/fakes/fake-code-fixer.ts';
import { FakeIssueSource } from '../support/fakes/fake-issue-source.ts';
import { FakePullRequestHost } from '../support/fakes/fake-pull-request-host.ts';
import { FakeQualityGate } from '../support/fakes/fake-quality-gate.ts';
import { FakeReportPublisher } from '../support/fakes/fake-report-publisher.ts';
import { FakeServiceHealth } from '../support/fakes/fake-service-health.ts';
import { FakeShiftLock, type FakeLockState } from '../support/fakes/fake-shift-lock.ts';
import { FakeTestRunner } from '../support/fakes/fake-test-runner.ts';
import { FakeWorkspace } from '../support/fakes/fake-workspace.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryHandedOverIssues } from '../support/fakes/in-memory-handed-over-issues.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { InMemoryTaskLedger } from '../support/fakes/in-memory-task-ledger.ts';
import { InMemoryTestBaselines } from '../support/fakes/in-memory-test-baselines.ts';
import { listFileNames } from '../support/harness-fs.ts';
import { clockContract } from './suites/clock-contract.ts';
import { codeFixerContract } from './suites/code-fixer-contract.ts';
import { handedOverIssuesContract } from './suites/handed-over-issues-contract.ts';
import { issueSourceContract } from './suites/issue-source-contract.ts';
import { pullRequestHostContract } from './suites/pull-request-host-contract.ts';
import { qualityGateContract } from './suites/quality-gate-contract.ts';
import { reportPublisherContract } from './suites/report-publisher-contract.ts';
import { runLogContract } from './suites/run-log-contract.ts';
import { serviceHealthContract } from './suites/service-health-contract.ts';
import { shiftLockContract } from './suites/shift-lock-contract.ts';
import { taskLedgerContract } from './suites/task-ledger-contract.ts';
import { testBaselinesContract } from './suites/test-baselines-contract.ts';
import { testRunnerContract } from './suites/test-runner-contract.ts';
import { workspaceContract } from './suites/workspace-contract.ts';

// Every in-memory fake must behave like its port promises; Step 4 runs the same suites against the
// real adapters, so a use case tested with a fake behaves the same in production.

const PORTS_DIR = fileURLToPath(new URL('../../src/domain/ports/', import.meta.url));

function done(): Promise<void> {
  return Promise.resolve();
}

/** One entry per file in src/domain/ports, keyed by its name without `.ts`. */
const CONTRACTS: Readonly<Record<string, () => void>> = {
  'issue-source': registerIssueSource,
  'code-fixer': registerCodeFixer,
  workspace: registerWorkspace,
  'pull-request-host': registerPullRequestHost,
  'quality-gate': registerQualityGate,
  'test-runner': registerTestRunner,
  'service-health': () => {
    serviceHealthContract('FakeServiceHealth', () => {
      const port = new FakeServiceHealth(new FixedClock());
      const breakDown = (...services: Service[]): Promise<void> => {
        port.breakFor(60_000, ...services);
        return done();
      };
      return Promise.resolve({ port, driver: { breakDown } });
    });
  },
  'handed-over-issues': () => {
    handedOverIssuesContract('InMemoryHandedOverIssues', () =>
      Promise.resolve({ port: new InMemoryHandedOverIssues(), driver: undefined }),
    );
  },
  'shift-lock': () => {
    shiftLockContract('FakeShiftLock', () => {
      const state: FakeLockState = { fixerRuns: [], containers: [] };
      const port = new FakeShiftLock(state);
      const crash = (): Promise<void> => {
        port.crash();
        return done();
      };
      return Promise.resolve({ port, driver: { another: () => new FakeShiftLock(state), crash } });
    });
  },
  'test-baselines': () => {
    testBaselinesContract('InMemoryTestBaselines', () =>
      Promise.resolve({ port: new InMemoryTestBaselines(), driver: undefined }),
    );
  },
  'task-ledger': () => {
    taskLedgerContract('InMemoryTaskLedger', () =>
      Promise.resolve({ port: new InMemoryTaskLedger(), driver: undefined }),
    );
  },
  'run-log': () => {
    runLogContract('InMemoryRunLog', (clock) =>
      Promise.resolve({ port: new InMemoryRunLog(clock), driver: undefined }),
    );
  },
  'report-publisher': registerReportPublisher,
  clock: () => {
    clockContract('FixedClock', () =>
      Promise.resolve({ port: new FixedClock(), driver: undefined }),
    );
  },
};

describe('port contracts against the in-memory fakes', () => {
  it('has a contract suite for every port in src/domain/ports', () => {
    const ports = listFileNames(PORTS_DIR)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => name.slice(0, -'.ts'.length));

    expect(Object.keys(CONTRACTS).sort(compareCodeUnits)).toEqual(ports);
  });

  for (const register of Object.values(CONTRACTS)) {
    register();
  }
});

function registerIssueSource(): void {
  issueSourceContract('FakeIssueSource', () => {
    const port = new FakeIssueSource();
    const seed = (issues: Parameters<FakeIssueSource['setIssues']>[0]): Promise<void> => {
      port.setIssues(issues);
      return done();
    };
    return Promise.resolve({ port, driver: { seed } });
  });
}

function registerCodeFixer(): void {
  codeFixerContract('FakeCodeFixer', () => {
    const port = new FakeCodeFixer();
    return Promise.resolve({
      port,
      driver: {
        willReturn: (outcome) => {
          port.willRun({ outcome });
          return done();
        },
        willFailTransiently: () => {
          port.willRun({ error: new TransientError('FIXER_RETRY', 'The fixer asked for a retry') });
          return done();
        },
        promptsSeen: () =>
          Promise.resolve(
            port.requests().map((request) => [request.brief, request.feedback ?? ''].join('\n\n')),
          ),
      },
    });
  });
}

function registerWorkspace(): void {
  workspaceContract('FakeWorkspace', (setup) => {
    const port = new FakeWorkspace(setup);
    return Promise.resolve({
      port,
      driver: {
        writeFile: (path, content) => {
          port.writeFile(path, content);
          return done();
        },
        deleteFile: (path) => {
          port.deleteFile(path);
          return done();
        },
        commitCount: (branch) => Promise.resolve(port.commitsOn(branch).length),
        remoteSha: (branch) => Promise.resolve(port.remoteSha(branch)),
        changeGitSetting: () => {
          port.changeGitSetting('.git/config');
          return Promise.resolve('.git/config');
        },
        createIgnoredFile: (path) => {
          port.createIgnoredFile(path);
          return done();
        },
        fileExists: (path) => Promise.resolve(port.readFile(path) !== undefined),
      },
    });
  });
}

function registerPullRequestHost(): void {
  pullRequestHostContract('FakePullRequestHost', () => {
    const heads = new Map<string, string>();
    const port = new FakePullRequestHost((branch) => heads.get(branch));
    return Promise.resolve({
      port,
      driver: {
        push: (branch, sha) => {
          heads.set(branch, sha);
          return done();
        },
        block: (pr) => {
          port.block(pr);
          return done();
        },
        conflict: (pr) => {
          port.conflict(pr);
          return done();
        },
        // The fake keeps the comments of the crew only, which are all `view` shows.
        commentAsOther: () => done(),
        pullRequestCount: (branch) =>
          Promise.resolve(port.pullRequests().filter((pr) => pr.draft.branch === branch).length),
      },
    });
  });
}

function registerQualityGate(): void {
  qualityGateContract('FakeQualityGate', () => {
    const port = new FakeQualityGate();
    return Promise.resolve({
      port,
      driver: {
        analyse: (pr, ...analyses) => {
          port.analyse(pr, ...analyses);
          return done();
        },
      },
    });
  });
}

function registerTestRunner(): void {
  testRunnerContract('FakeTestRunner', () => {
    const port = new FakeTestRunner();
    return Promise.resolve({
      port,
      driver: {
        willReport: (result) => {
          port.willReport(result);
          return done();
        },
        commit: () => Promise.resolve('c'.repeat(40)),
      },
    });
  });
}

function registerReportPublisher(): void {
  reportPublisherContract('FakeReportPublisher', () => {
    const port = new FakeReportPublisher();
    return Promise.resolve({
      port,
      driver: { deliveries: () => Promise.resolve(port.reports().length) },
    });
  });
}
