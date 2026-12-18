import { TransientError } from '../../src/domain/errors.ts';
import { FakeCodeFixer } from '../support/fakes/fake-code-fixer.ts';
import { FakeIssueSource } from '../support/fakes/fake-issue-source.ts';
import { FakePullRequestHost } from '../support/fakes/fake-pull-request-host.ts';
import { FakeQualityGate } from '../support/fakes/fake-quality-gate.ts';
import { FakeReportPublisher } from '../support/fakes/fake-report-publisher.ts';
import { FakeTestRunner } from '../support/fakes/fake-test-runner.ts';
import { FakeWorkspace } from '../support/fakes/fake-workspace.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { InMemoryTaskLedger } from '../support/fakes/in-memory-task-ledger.ts';
import { clockContract } from './suites/clock-contract.ts';
import { codeFixerContract } from './suites/code-fixer-contract.ts';
import { issueSourceContract } from './suites/issue-source-contract.ts';
import { pullRequestHostContract } from './suites/pull-request-host-contract.ts';
import { qualityGateContract } from './suites/quality-gate-contract.ts';
import { reportPublisherContract } from './suites/report-publisher-contract.ts';
import { runLogContract } from './suites/run-log-contract.ts';
import { taskLedgerContract } from './suites/task-ledger-contract.ts';
import { testRunnerContract } from './suites/test-runner-contract.ts';
import { workspaceContract } from './suites/workspace-contract.ts';

// Every in-memory fake must behave like its port promises; Step 4 runs the same suites against the
// real adapters, so a use case tested with a fake behaves the same in production.

function done(): Promise<void> {
  return Promise.resolve();
}

issueSourceContract('FakeIssueSource', () => {
  const port = new FakeIssueSource();
  const seed = (issues: Parameters<FakeIssueSource['setIssues']>[0]): Promise<void> => {
    port.setIssues(issues);
    return done();
  };
  return Promise.resolve({ port, driver: { seed } });
});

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
    },
  });
});

pullRequestHostContract('FakePullRequestHost', () => {
  const port = new FakePullRequestHost();
  return Promise.resolve({
    port,
    driver: {
      conflict: (pr) => {
        port.conflict(pr);
        return done();
      },
      pullRequestCount: (branch) =>
        Promise.resolve(port.pullRequests().filter((pr) => pr.draft.branch === branch).length),
    },
  });
});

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

testRunnerContract('FakeTestRunner', () => {
  const port = new FakeTestRunner();
  return Promise.resolve({
    port,
    driver: {
      willReport: (result) => {
        port.willReport(result);
        return done();
      },
    },
  });
});

taskLedgerContract('InMemoryTaskLedger', () =>
  Promise.resolve({ port: new InMemoryTaskLedger(), driver: undefined }),
);

runLogContract('InMemoryRunLog', (clock) =>
  Promise.resolve({ port: new InMemoryRunLog(clock), driver: undefined }),
);

reportPublisherContract('FakeReportPublisher', () => {
  const port = new FakeReportPublisher();
  return Promise.resolve({
    port,
    driver: { deliveries: () => Promise.resolve(port.reports().length) },
  });
});

clockContract('FixedClock', () => Promise.resolve({ port: new FixedClock(), driver: undefined }));
