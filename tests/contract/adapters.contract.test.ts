import { join } from 'node:path';

import { describe } from 'vitest';

import { MavenTestRunner } from '../../src/infrastructure/build/maven-test-runner.ts';
import { GhCliPullRequestHost } from '../../src/infrastructure/github/gh-cli-pull-request-host.ts';
import { JsonlRunLog } from '../../src/infrastructure/logging/jsonl-run-log.ts';
import { FileTaskLedger } from '../../src/infrastructure/persistence/file-task-ledger.ts';
import { SonarCloudIssueSource } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { installFakeBinaries } from '../support/bin/fake-binaries.ts';
import {
  readGitHub,
  writeGitHub,
  type GitHubPullRequest,
  type GitHubState,
} from '../support/bin/fake-github.ts';
import { runnerWith } from '../support/fake-tools.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { gitWorkspace } from '../support/git-workspace.ts';
import { makeTempDir, removeTree } from '../support/harness-fs.ts';
import { connectionTo, retryingHttp, startStubSonar, toApiIssue } from '../support/sonar.ts';
import { TempGitRepo } from '../support/temp-git-repo.ts';
import { tirionFixer, tirionResult } from '../support/tirion.ts';
import { codeFixerContract } from './suites/code-fixer-contract.ts';
import { issueSourceContract } from './suites/issue-source-contract.ts';
import { pullRequestHostContract } from './suites/pull-request-host-contract.ts';
import { qualityGateContract } from './suites/quality-gate-contract.ts';
import { runLogContract } from './suites/run-log-contract.ts';
import { taskLedgerContract } from './suites/task-ledger-contract.ts';
import { testRunnerContract } from './suites/test-runner-contract.ts';
import { workspaceContract } from './suites/workspace-contract.ts';

// The real adapters against the same suites as the in-memory fakes (fakes.contract.test.ts).

/** A new temp folder for one subject, and its cleanup. */
function tempFolder(): { path: string; cleanup: () => Promise<void> } {
  const path = makeTempDir('contract');
  return {
    path,
    cleanup: () => {
      removeTree(path);
      return Promise.resolve();
    },
  };
}

describe('port contracts against the real adapters', () => {
  taskLedgerContract('FileTaskLedger', () => {
    const folder = tempFolder();
    const port = new FileTaskLedger(join(folder.path, 'ledger.json'), new FixedClock());
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });

  workspaceContract(
    'GitCliWorkspace',
    async ({ defaultBranch, files }) => {
      const repo = await TempGitRepo.create({ defaultBranch, files });
      return {
        port: gitWorkspace(repo),
        driver: {
          writeFile: (path, content) => {
            repo.writeFile(path, content);
            return Promise.resolve();
          },
          deleteFile: (path) => {
            repo.deleteFile(path);
            return Promise.resolve();
          },
          commitCount: (branch) => repo.commitCount(`origin/${defaultBranch}..${branch}`),
          remoteSha: (branch) => repo.originSha(branch),
        },
        cleanup: () => {
          repo.cleanup();
          return Promise.resolve();
        },
      };
    },
    { timeout: 60_000 },
  );

  pullRequestHostContract(
    'GhCliPullRequestHost',
    () => {
      const fakes = installFakeBinaries({ gh: { rules: [], stateful: true } });
      const change = (edit: (state: GitHubState) => void): Promise<void> => {
        const state = readGitHub(fakes.dir);
        edit(state);
        writeGitHub(fakes.dir, state);
        return Promise.resolve();
      };
      const prIn = (state: GitHubState, number: number): GitHubPullRequest | undefined =>
        state.pullRequests.find((pr) => pr.number === number);
      return Promise.resolve({
        port: new GhCliPullRequestHost(runnerWith(fakes), { repoSlug: 'example/target' }),
        driver: {
          push: (branch, sha) =>
            change((state) => {
              state.heads = { ...state.heads, [branch]: sha };
            }),
          conflict: (number) =>
            change((state) => {
              Object.assign(prIn(state, number) ?? {}, { mergeable: 'CONFLICTING' });
            }),
          block: (number) =>
            change((state) => {
              Object.assign(prIn(state, number) ?? {}, { mergeStateStatus: 'BLOCKED' });
            }),
          pullRequestCount: (branch) =>
            Promise.resolve(
              readGitHub(fakes.dir).pullRequests.filter((pr) => pr.branch === branch).length,
            ),
        },
        cleanup: () => {
          fakes.cleanup();
          return Promise.resolve();
        },
      });
    },
    { timeout: 60_000 },
  );

  testRunnerContract(
    'MavenTestRunner',
    () => {
      const fakes = installFakeBinaries();
      return Promise.resolve({
        port: new MavenTestRunner(runnerWith(fakes), { repoPath: fakes.dir }),
        driver: {
          willReport: ({ status, output }) => {
            const exitCode = status === 'PASSED' ? 0 : 1;
            fakes.setScenario('mvn', { rules: [{ args: [], exitCode, stdout: output }] });
            return Promise.resolve();
          },
        },
        cleanup: () => {
          fakes.cleanup();
          return Promise.resolve();
        },
      });
    },
    { timeout: 60_000 },
  );

  codeFixerContract(
    'TirionCliCodeFixer',
    () => {
      const fakes = installFakeBinaries();
      const next = (exitCode: number, stdout: string): Promise<void> => {
        fakes.setScenario('tirion', { rules: [{ args: [], exitCode, stdout }] });
        return Promise.resolve();
      };
      const failures = new Map([
        ['FAILED', 1],
        ['TIMED_OUT', 143],
      ]);
      return Promise.resolve({
        port: tirionFixer(runnerWith(fakes), new InMemoryRunLog(new FixedClock()), {
          repoPath: fakes.dir,
        }),
        driver: {
          willReturn: ({ status, summary }) => {
            const stopReason = status === 'REFUSED' ? 'refusal' : 'end_turn';
            const result = tirionResult({ final_text: summary, stop_reason: stopReason });
            return next(failures.get(status) ?? 0, result);
          },
          willFailTransiently: () => next(75, ''),
          promptsSeen: () => Promise.resolve(fakes.calls().map((call) => call.input ?? '')),
        },
        cleanup: () => {
          fakes.cleanup();
          return Promise.resolve();
        },
      });
    },
    { timeout: 60_000 },
  );

  runLogContract('JsonlRunLog', (clock) => {
    const folder = tempFolder();
    const port = new JsonlRunLog({ path: join(folder.path, 'events.jsonl'), clock, secrets: [] });
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });

  issueSourceContract('SonarCloudIssueSource', async () => {
    const server = await startStubSonar();
    return {
      port: new SonarCloudIssueSource(retryingHttp(), connectionTo(server)),
      driver: {
        seed: (issues) => {
          server.setIssues(issues.map(toApiIssue));
          return Promise.resolve();
        },
      },
      cleanup: () => server.close(),
    };
  });

  qualityGateContract('SonarCloudQualityGate', async () => {
    const server = await startStubSonar();
    return {
      port: new SonarCloudQualityGate(retryingHttp(), connectionTo(server)),
      driver: {
        analyse: (pr, ...analyses) => {
          server.analyse(pr, ...analyses);
          return Promise.resolve();
        },
      },
      cleanup: () => server.close(),
    };
  });
});
