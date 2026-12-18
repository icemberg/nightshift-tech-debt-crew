import { join } from 'node:path';

import { describe } from 'vitest';

import { JsonlRunLog } from '../../src/infrastructure/logging/jsonl-run-log.ts';
import { FileTaskLedger } from '../../src/infrastructure/persistence/file-task-ledger.ts';
import { SonarCloudIssueSource } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { gitWorkspace } from '../support/git-workspace.ts';
import { makeTempDir, removeTree } from '../support/harness-fs.ts';
import { connectionTo, retryingHttp, startStubSonar, toApiIssue } from '../support/sonar.ts';
import { TempGitRepo } from '../support/temp-git-repo.ts';
import { issueSourceContract } from './suites/issue-source-contract.ts';
import { qualityGateContract } from './suites/quality-gate-contract.ts';
import { runLogContract } from './suites/run-log-contract.ts';
import { taskLedgerContract } from './suites/task-ledger-contract.ts';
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
