import { join } from 'node:path';

import { runCli, type CliResult } from '../../src/bootstrap/cli.ts';
import { createCrew, type Crew, type Platform } from '../../src/bootstrap/container.ts';
import { loadConfig } from '../../src/config/schema.ts';
import { nightDate } from '../../src/domain/policies/night-date.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { installFakeBinaries, type FakeBinaries } from './bin/fake-binaries.ts';
import { validConfigEnv, type Env } from './config-env.ts';
import { NOW } from './domain.ts';
import { FixedClock } from './fakes/fixed-clock.ts';
import { startStubSonar } from './sonar.ts';
import type { StubSonarServer } from './stub-sonar-server.ts';
import { TempGitRepo } from './temp-git-repo.ts';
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
  public readonly runsDir: string;
  public readonly stateDir: string;
  public readonly mavenDir: string;
  public readonly env: Env;
  public readonly platform: Platform;

  private constructor(
    parts: { repo: TempGitRepo; fakes: FakeBinaries; sonar: StubSonarServer },
    settings: Env,
  ) {
    this.repo = parts.repo;
    this.fakes = parts.fakes;
    this.sonar = parts.sonar;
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
    const runner = new ProcessRunner({ env: this.repo.env });
    const { extraEnv } = this.fakes;
    this.platform = {
      runner: {
        run: (request) => runner.run({ ...request, env: { ...request.env, ...extraEnv } }),
      },
      clock: new FixedClock(),
      sonarUrl: this.sonar.url,
    };
  }

  public static async create(settings: Env = {}): Promise<CliWorld> {
    const sonar = await startStubSonar(settings.SONAR_TOKEN ?? SONAR_TOKEN);
    const repo = await TempGitRepo.create({ files: { [APP]: APP_SOURCE } });
    const version = (stdout: string) => ({ rules: [{ args: [], exitCode: 0, stdout }] });
    const fakes = installFakeBinaries({
      tirion: version('tirion 1.0.0\n'),
      gh: { rules: [{ args: ['auth', 'status'], exitCode: 0 }], stateful: true },
      mvn: version('Apache Maven 3.9.6\nMaven home: /opt/maven\n'),
    });
    return new CliWorld({ repo, fakes, sonar }, settings);
  }

  public run(args: readonly string[], overrides: Env = {}): Promise<CliResult> {
    return runCli(args, { ...this.env, ...overrides }, this.platform);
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
    this.fakes.cleanup();
    this.repo.cleanup();
  }
}
