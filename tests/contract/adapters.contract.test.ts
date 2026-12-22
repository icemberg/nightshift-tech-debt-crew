import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { TransientError } from '../../src/domain/errors.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../src/domain/ports/report-publisher.ts';
import type { Service } from '../../src/domain/ports/service-health.ts';
import {
  CheckoutTestRunner,
  type FolderTestRunner,
} from '../../src/infrastructure/build/checkout-test-runner.ts';
import { DockerMavenTestRunner } from '../../src/infrastructure/build/docker-maven-test-runner.ts';
import { MavenTestRunner } from '../../src/infrastructure/build/maven-test-runner.ts';
import { SystemClock } from '../../src/infrastructure/clock/system-clock.ts';
import { GhCliPullRequestHost } from '../../src/infrastructure/github/gh-cli-pull-request-host.ts';
import { FileShiftLock } from '../../src/infrastructure/lock/file-shift-lock.ts';
import { JsonlRunLog } from '../../src/infrastructure/logging/jsonl-run-log.ts';
import { SecretRedactor } from '../../src/infrastructure/logging/secret-redactor.ts';
import type { CommandRunner } from '../../src/infrastructure/process/process-runner.ts';
import { FileHandedOverIssues } from '../../src/infrastructure/persistence/file-handed-over-issues.ts';
import { FileTaskLedger } from '../../src/infrastructure/persistence/file-task-ledger.ts';
import { FileTestBaselines } from '../../src/infrastructure/persistence/file-test-baselines.ts';
import { CompositeReportPublisher } from '../../src/infrastructure/report/composite-report-publisher.ts';
import { DiscordReportPublisher } from '../../src/infrastructure/report/discord-report-publisher.ts';
import { HtmlReportPublisher } from '../../src/infrastructure/report/html-report-publisher.ts';
import { MarkdownReportPublisher } from '../../src/infrastructure/report/markdown-report-publisher.ts';
import {
  ProbedServiceHealth,
  type ServiceProbe,
} from '../../src/infrastructure/setup/probed-service-health.ts';
import { SonarCloudIssueSource } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { installFakeBinaries } from '../support/bin/fake-binaries.ts';
import {
  readGitHub,
  writeGitHub,
  type GitHubPullRequest,
  type GitHubState,
} from '../support/bin/fake-github.ts';
import { compareCodeUnits } from '../../src/infrastructure/compare-code-units.ts';
import { runnerWith } from '../support/fake-tools.ts';
import { FakeHttpSender } from '../support/fakes/fake-http-sender.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../support/fakes/in-memory-run-log.ts';
import { gitWorkspace } from '../support/git-workspace.ts';
import {
  appendText,
  fileExists,
  makeTempDir,
  readSourcesUnder,
  readText,
  removeTree,
  writeText,
} from '../support/harness-fs.ts';
import { PROJECT, TIME_ZONE } from '../support/report.ts';
import { connectionTo, directHttp, startStubSonar, toApiIssue } from '../support/sonar.ts';
import { TempGitRepo } from '../support/temp-git-repo.ts';
import { tirionFixer, tirionResult } from '../support/tirion.ts';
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

// The real adapters against the same suites as the in-memory fakes (fakes.contract.test.ts).

const PORTS_DIR = fileURLToPath(new URL('../../src/domain/ports/', import.meta.url));
const INFRASTRUCTURE_DIR = fileURLToPath(new URL('../../src/infrastructure/', import.meta.url));

/** One entry per port with a real adapter, keyed by its file name in src/domain/ports without `.ts`. */
const CONTRACTS: Readonly<Record<string, () => void>> = {
  'task-ledger': registerTaskLedger,
  workspace: registerWorkspace,
  'pull-request-host': registerPullRequestHost,
  'test-runner': registerTestRunners,
  'test-baselines': registerTestBaselines,
  'service-health': registerServiceHealth,
  'shift-lock': registerShiftLock,
  'handed-over-issues': registerHandedOverIssues,
  'code-fixer': registerCodeFixer,
  'run-log': registerRunLog,
  'issue-source': registerIssueSource,
  'quality-gate': registerQualityGate,
  clock: registerClock,
  'report-publisher': registerReportPublisher,
};

/** The ports some class in src/infrastructure implements: `implements TaskLedger` -> `task-ledger`. */
function portsWithAdapter(): readonly string[] {
  const names = readSourcesUnder(INFRASTRUCTURE_DIR)
    .flatMap((source) => [...source.matchAll(/\bimplements (\w+)/g)])
    .map((match) => (match[1] ?? '').replaceAll(/\B[A-Z]/g, '-$&').toLowerCase());
  return [...new Set(names)]
    .filter((name) => fileExists(join(PORTS_DIR, `${name}.ts`)))
    .sort(compareCodeUnits);
}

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
  it('has a contract suite for every port with a real adapter in src/infrastructure', () => {
    expect(Object.keys(CONTRACTS).sort(compareCodeUnits)).toEqual(portsWithAdapter());
  });

  for (const register of Object.values(CONTRACTS)) {
    register();
  }
});

function registerReportPublisher(): void {
  const clock = new FixedClock();
  const redactor = new SecretRedactor([]);
  registerFilePublisher('MarkdownReportPublisher', 'morning-report.md', (folder) => {
    return new MarkdownReportPublisher(clock, { folder, redactor });
  });
  registerFilePublisher('HtmlReportPublisher', 'morning-report.html', (folder) => {
    const options = { folder, redactor, timeZone: TIME_ZONE, project: PROJECT };
    return new HtmlReportPublisher(clock, options);
  });
  registerDiscordPublisher();
  registerFilePublisher('CompositeReportPublisher', 'morning-report.md', (folder) => {
    return new CompositeReportPublisher([new MarkdownReportPublisher(clock, { folder, redactor })]);
  });
}

/** Each night has a log of its own, which says whether its message was sent. */
function registerDiscordPublisher(): void {
  reportPublisherContract('DiscordReportPublisher', () => {
    const sender = new FakeHttpSender();
    const logs = new Map<string, InMemoryRunLog>();
    const logOf = (night: string): InMemoryRunLog => {
      const log = logs.get(night) ?? new InMemoryRunLog(new FixedClock());
      logs.set(night, log);
      return log;
    };
    const options = {
      webhookUrl: 'https://discord.example/hook',
      pullRequestsUrl: 'https://github.com/example/target/pulls',
      timeZone: TIME_ZONE,
      redactor: new SecretRedactor([]),
    };
    const publish = (report: Report): Promise<PublishOutcome> =>
      new DiscordReportPublisher(sender, logOf(report.id), {
        ...options,
        createWaiter: () => (call) => call(),
      }).publish(report);
    const driver = { deliveries: () => Promise.resolve(sender.posts.length) };
    return Promise.resolve({ port: { publish }, driver });
  });
}

/** A publisher has the folder of one night, so each night gets one of its own here. */
function registerFilePublisher(
  name: string,
  file: string,
  create: (folder: string) => ReportPublisher,
): void {
  reportPublisherContract(name, () => {
    const { path, cleanup } = tempFolder();
    const nights = new Set<string>();
    const publisherFor = (night: string): ReportPublisher => create(join(path, night));
    return Promise.resolve({
      port: {
        publish: (report) => {
          nights.add(report.id);
          return publisherFor(report.id).publish(report);
        },
      },
      driver: {
        deliveries: () => {
          const files = [...nights].map((night) => join(path, night, file));
          return Promise.resolve(files.filter(fileExists).length);
        },
      },
      cleanup,
    });
  });
}

function registerServiceHealth(): void {
  serviceHealthContract('ProbedServiceHealth', () => {
    const down = new Set<Service>();
    const probe = (service: ServiceProbe['service']): ServiceProbe => ({
      service,
      ask: () =>
        down.has(service)
          ? Promise.reject(new TransientError('HTTP_503', 'down'))
          : Promise.resolve('fine'),
    });
    const port = new ProbedServiceHealth([probe('github'), probe('sonarqube'), probe('docker')]);
    const breakDown = (...services: Service[]): Promise<void> => {
      services.forEach((service) => down.add(service));
      return Promise.resolve();
    };
    return Promise.resolve({ port, driver: { breakDown } });
  });
}

function registerHandedOverIssues(): void {
  handedOverIssuesContract('FileHandedOverIssues', () => {
    const { path, cleanup } = tempFolder();
    const options = { path: join(path, 'handed-over.json'), ledgersFolder: path };
    const port = new FileHandedOverIssues(options, new FixedClock());
    return Promise.resolve({ port, driver: undefined, cleanup });
  });
}

function registerShiftLock(): void {
  shiftLockContract(
    'FileShiftLock',
    () => {
      const folder = tempFolder();
      const path = join(folder.path, 'shift.lock');
      const options = { path, containers: ['nightshift-tests-x'], clock: new FixedClock() };
      const another = (): FileShiftLock => new FileShiftLock({ ...options, stopWithinMs: 500 });
      const port = another();
      // What a killed process leaves: its file, and nobody who answers.
      const crash = async (): Promise<void> => {
        const text = readText(path);
        await port.release();
        writeText(path, text);
      };
      return Promise.resolve({ port, driver: { another, crash }, cleanup: folder.cleanup });
    },
    { timeout: 30_000 },
  );
}

function registerTestBaselines(): void {
  testBaselinesContract('FileTestBaselines', () => {
    const folder = tempFolder();
    const port = new FileTestBaselines(join(folder.path, 'test-baselines'), new FixedClock());
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });
}

function registerTaskLedger(): void {
  taskLedgerContract('FileTaskLedger', () => {
    const folder = tempFolder();
    const port = new FileTaskLedger(join(folder.path, 'ledger.json'), new FixedClock());
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });
}

function registerWorkspace(): void {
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
          changeGitSetting: () => {
            appendText(join(repo.workDir, '.git', 'config'), '[filter "x"]\n\tclean = cat\n');
            return Promise.resolve('.git/config');
          },
          createIgnoredFile: (path) => {
            repo.writeFile(path, 'built\n');
            return Promise.resolve();
          },
          fileExists: (path) => Promise.resolve(fileExists(join(repo.workDir, path))),
        },
        cleanup: () => {
          repo.cleanup();
          return Promise.resolve();
        },
      };
    },
    { timeout: 60_000 },
  );
}

function registerPullRequestHost(): void {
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
          commentAsOther: (number, text) =>
            change((state) => {
              const pr = prIn(state, number);
              Object.assign(pr ?? {}, { othersComments: [...(pr?.othersComments ?? []), text] });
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
}

function registerTestRunners(): void {
  registerTestRunner('CheckoutTestRunner with MavenTestRunner', 'mvn', (runner) => {
    return new MavenTestRunner(runner, {});
  });
  registerTestRunner(
    'CheckoutTestRunner with DockerMavenTestRunner',
    'docker',
    (runner, repoPath) => {
      return new DockerMavenTestRunner(runner, { repoPath, localRepository: repoPath });
    },
  );
}

function registerTestRunner(
  name: string,
  bin: 'mvn' | 'docker',
  create: (runner: CommandRunner, repoPath: string) => FolderTestRunner,
): void {
  testRunnerContract(
    name,
    async () => {
      const fakes = installFakeBinaries();
      const repo = await TempGitRepo.create();
      const runner = runnerWith(fakes);
      const repoPath = repo.workDir;
      return {
        port: new CheckoutTestRunner(runner, { repoPath }, create(runner, repoPath)),
        driver: {
          willReport: ({ status, output }) => {
            const exitCode = status === 'PASSED' ? 0 : 1;
            const running = { args: ['version'], exitCode: 0, stdout: '27.0.3' };
            fakes.setScenario(bin, { rules: [running, { args: [], exitCode, stdout: output }] });
            return Promise.resolve();
          },
          commit: async () => (await repo.git(['rev-parse', 'HEAD'])).trim(),
        },
        cleanup: () => {
          fakes.cleanup();
          repo.cleanup();
          return Promise.resolve();
        },
      };
    },
    { timeout: 60_000 },
  );
}

function registerCodeFixer(): void {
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
}

function registerRunLog(): void {
  runLogContract('JsonlRunLog', (clock) => {
    const folder = tempFolder();
    const port = new JsonlRunLog({ path: join(folder.path, 'events.jsonl'), clock, secrets: [] });
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });
}

function registerIssueSource(): void {
  issueSourceContract('SonarCloudIssueSource', async () => {
    const server = await startStubSonar();
    return {
      port: new SonarCloudIssueSource(directHttp(), connectionTo(server), [
        ...['java:S1118', 'java:S1481'],
      ]),
      driver: {
        seed: (issues) => {
          server.setIssues(issues.map(toApiIssue));
          return Promise.resolve();
        },
      },
      cleanup: () => server.close(),
    };
  });
}

function registerClock(): void {
  clockContract('SystemClock', () =>
    Promise.resolve({
      port: new SystemClock(),
      driver: undefined,
      cleanup: () => Promise.resolve(),
    }),
  );
}

function registerQualityGate(): void {
  qualityGateContract('SonarCloudQualityGate', async () => {
    const server = await startStubSonar();
    return {
      port: new SonarCloudQualityGate(directHttp(), connectionTo(server)),
      driver: {
        analyse: (pr, ...analyses) => {
          server.analyse(pr, ...analyses);
          return Promise.resolve();
        },
      },
      cleanup: () => server.close(),
    };
  });
}
