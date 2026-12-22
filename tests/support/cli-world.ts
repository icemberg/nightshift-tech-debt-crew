import { join } from 'node:path';

import { runCli, type CliResult } from '../../src/bootstrap/cli.ts';
import { createCrew, type Crew } from '../../src/bootstrap/create-crew.ts';
import type { Platform } from '../../src/bootstrap/platform.ts';
import { loadConfig } from '../../src/config/schema.ts';
import { nightDate } from '../../src/domain/policies/night-date.ts';
import { installFakeBinaries, type FakeBinaries } from './bin/fake-binaries.ts';
import { readGitHub, writeGitHub } from './bin/fake-github.ts';
import { validConfigEnv, type Env } from './config-env.ts';
import { NOW } from './domain.ts';
import { FakeHttpSender } from './fakes/fake-http-sender.ts';
import { readText } from './harness-fs.ts';
import { ScriptedModelServer, type ModelScript } from './scripted-model-server.ts';
import { startStubSonar } from './sonar.ts';
import type { StubSonarServer } from './stub-sonar-server.ts';
import { TempGitRepo } from './temp-git-repo.ts';
import { testPlatform } from './test-platform.ts';
import { APP, APP_SOURCE } from './use-case-world.ts';

export const CLI_NIGHT = nightDate(NOW, '06:00');

const SONAR_TOKEN = 'test-sonar-token';

/**
 * Everything the program reaches: a real git clone with a local origin, fake tirion, gh and mvn, and a
 * stub SonarQube. The container and the CLI in it are the real ones.
 */
export class CliWorld {
  public readonly repo: TempGitRepo;
  public readonly fakes: FakeBinaries;
  public readonly sonar: StubSonarServer;
  public readonly model: ScriptedModelServer;
  /** What went to Discord. */
  public readonly sender = new FakeHttpSender();
  public readonly runsDir: string;
  public readonly stateDir: string;
  public readonly mavenDir: string;
  public readonly env: Env;
  public readonly platform: Platform;

  private constructor(parts: Pick<CliWorld, 'repo' | 'fakes' | 'sonar' | 'model'>, settings: Env) {
    this.repo = parts.repo;
    this.fakes = parts.fakes;
    this.sonar = parts.sonar;
    this.model = parts.model;
    this.runsDir = join(this.repo.root, 'runs');
    this.stateDir = join(this.repo.root, 'state');
    this.mavenDir = join(this.repo.root, 'm2');
    this.env = validConfigEnv({
      TARGET_REPO_PATH: this.repo.workDir,
      RUNS_DIR: this.runsDir,
      STATE_DIR: this.stateDir,
      MAX_SEVERITY: 'MAJOR',
      ...settings,
    });
    this.platform = testPlatform({
      env: this.repo.env,
      extraEnv: this.fakes.extraEnv,
      sonarUrl: this.sonar.url,
      modelUrl: this.model.url,
      sender: this.sender,
    });
  }

  /** SonarQube passes every pull request from now on, at the commit its branch has then. */
  public passEveryGate(): void {
    this.sonar.passPullRequests(() => this.pullRequestHeads());
  }

  /** Without a model script, every model call fails. */
  public static async create(settings: Env = {}, model: ModelScript = []): Promise<CliWorld> {
    const sonar = await startStubSonar(settings.SONAR_TOKEN ?? SONAR_TOKEN);
    const repo = await TempGitRepo.create({ files: { [APP]: APP_SOURCE } });
    const version = (stdout: string) => ({ rules: [{ args: [], exitCode: 0, stdout }] });
    const fakes = installFakeBinaries({
      tirion: version('tirion 1.0.0\n'),
      gh: { rules: [{ args: ['auth', 'status'], exitCode: 0 }], stateful: true },
      mvn: version('Apache Maven 3.9.6\nMaven home: /opt/maven\n'),
    });
    const server = await ScriptedModelServer.start(model);
    return new CliWorld({ repo, fakes, sonar, model: server }, settings);
  }

  /** The commit on origin of each pull request, by number. Fake gh learns the pushed commits too. */
  private pullRequestHeads(): Readonly<Record<string, string>> {
    const { pullRequests } = readGitHub(this.fakes.dir);
    const headOf = (branch: string): string =>
      readText(join(this.repo.originDir, 'refs', 'heads', ...branch.split('/'))).trim();
    const heads = Object.fromEntries(pullRequests.map(({ branch }) => [branch, headOf(branch)]));
    writeGitHub(this.fakes.dir, { heads, pullRequests });
    return Object.fromEntries(
      pullRequests.map(({ number, branch }) => [String(number), headOf(branch)]),
    );
  }

  public run(
    args: readonly string[],
    overrides: Env = {},
    print?: (text: string) => void,
  ): Promise<CliResult> {
    return runCli(args, { ...this.env, ...overrides }, this.platform, print);
  }

  /** The wired use cases, on the same files as the commands. */
  public crew(night = CLI_NIGHT): Crew {
    return createCrew(loadConfig(this.env), this.platform, night);
  }

  /**
   * Points origin at an address. Doctor only reads it, but the dry run asks it for its branches, so a
   * test may run only doctor while it is a github.com address.
   */
  public async setOrigin(address: string): Promise<void> {
    await this.repo.git(['remote', 'set-url', 'origin', address]);
  }

  public async close(): Promise<void> {
    await this.sonar.close();
    await this.model.close();
    this.fakes.cleanup();
    this.repo.cleanup();
  }
}
