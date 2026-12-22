import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { ProcessResult } from '../process/process-runner.ts';
import type { DockerCli } from './docker-cli.ts';

/** Pinned by digest, so the image cannot change without a change here. */
export const SANDBOX_IMAGE =
  'maven:3.9-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584';

/** The exit code of `timeout` in the container when the time was up. */
export const TIME_LIMIT_EXIT_CODE = 124;

/** Where the container sees the Maven repository. */
export const LOCAL_REPOSITORY_ARG = '-Dmaven.repo.local=/m2';

// Docker, or `timeout` in the container, could not start the command.
const NOT_STARTED_EXIT_CODES: readonly (number | null)[] = [125, 126, 127];

/** How much longer we wait than the limit in the container, so that it can end by itself. */
const EXTRA_WAIT_SECONDS = 60;

const LIMITS = [
  ...['--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
  // As much swap as memory means none on top.
  ...['--cpus', '4', '--memory', '3g', '--memory-swap', '3g', '--pids-limit', '512'],
];

// Maven loads a native library from /tmp, so that one allows exec. The build output stays in memory: that is
// faster than a Windows disk, and nothing the tests build is left behind.
const IN_MEMORY = [
  ...['--tmpfs', '/tmp:rw,exec,nosuid,nodev,mode=1777,size=512m'],
  ...['--tmpfs', '/workspace/target:rw,nosuid,nodev,mode=1777,size=512m'],
];

/** Where surefire writes its reports in the container: inside the build output kept in memory. */
const REPORTS_TARGET = '/workspace/target/surefire-reports';

export interface SandboxRun {
  /**
   * `tests` runs code the model changed: no network, and a read-only Maven repository. `prefetch` fills that
   * repository with network, so it may only ever run code of the default branch.
   */
  readonly purpose: 'tests' | 'prefetch';
  /** The target repository. It names the container, so a leftover of an earlier run is found again. */
  readonly repoPath: string;
  /** The folder the container works in: a checkout or a clone of the target, never the target itself. */
  readonly workTree: string;
  /** A folder of this run where surefire may write its reports, beside the build output kept in memory. */
  readonly reportsFolder?: string | undefined;
  readonly localRepository: string;
  readonly timeoutSeconds: number;
  readonly command: readonly string[];
}

/**
 * Runs a command in a throwaway container (ARCHITECTURE.md §14). The time limit is inside the container, so
 * it also holds when the crew is gone. A container an earlier run left behind is removed first.
 *
 * @throws PermanentError DOCKER_NOT_RUNNING when Docker has stopped, and DOCKER_FAILED when the command never
 *   ran or said nothing. Neither says anything about the code.
 */
export async function runInSandbox(docker: DockerCli, run: SandboxRun): Promise<ProcessResult> {
  const name = containerName(run.purpose, run.repoPath);
  await docker.remove(name);
  const timeoutMs = (run.timeoutSeconds + EXTRA_WAIT_SECONDS) * 1000;
  const result = await docker.run(runArgs(name, run), timeoutMs);
  if (result.status === 'TIMED_OUT') {
    // Only the docker command was killed; the container may still run.
    await docker.remove(name);
  }
  const didNotStart = NOT_STARTED_EXIT_CODES.includes(result.exitCode);
  const isCut = wasCut(result);
  const isSilent = isCut && result.stdout.trim() === '';
  if (didNotStart || isCut) {
    // A Docker that stopped is an outage, which passes: DOCKER_NOT_RUNNING.
    await docker.serverVersion();
  }
  if (didNotStart || isSilent) {
    const said = outputExcerpt(result.stderr === '' ? result.stdout : result.stderr);
    const message = `Docker could not run the sandbox (exit ${String(result.exitCode)}); run: npm start -- doctor. It said: ${said}`;
    throw new PermanentError('DOCKER_FAILED', message);
  }
  return result;
}

/** Maven always ends with its verdict. Without it, the container may have died under it. */
function wasCut({ status, exitCode, stdout }: ProcessResult): boolean {
  const isVerdict = exitCode === 0 || exitCode === TIME_LIMIT_EXIT_CODE;
  return status === 'EXITED' && !isVerdict && !/\bBUILD (?:FAILURE|SUCCESS)\b/.test(stdout);
}

/** The user in the container: never root. On Linux it is the user of the crew, who owns the repository. */
export function containerUser(uid: number | undefined, gid: number | undefined): string {
  const isUsable = uid !== undefined && gid !== undefined && uid !== 0 && gid !== 0;
  return isUsable ? `${String(uid)}:${String(gid)}` : '1000:1000';
}

/** One name for each target and purpose, so what an earlier run left behind is found again. */
export function containerName(purpose: SandboxRun['purpose'], repoPath: string): string {
  const id = createHash('sha256').update(repoPath).digest('hex').slice(0, 12);
  return `nightshift-${purpose}-${id}`;
}

function runArgs(name: string, run: SandboxRun): readonly string[] {
  const { purpose, workTree, reportsFolder, localRepository, timeoutSeconds, command } = run;
  const isPrefetch = purpose === 'prefetch';
  return [
    ...['run', '--rm', '--init', '--pull', 'never', '--name', name],
    ...['--network', isPrefetch ? 'bridge' : 'none', ...LIMITS],
    ...['--user', containerUser(process.getuid?.(), process.getgid?.())],
    ...['--env', 'HOME=/tmp', '--workdir', '/workspace', ...IN_MEMORY],
    ...mount(workTree, '/workspace', 'writable'),
    // Else a test could change the git settings that the crew's own git reads outside the container.
    ...mount(join(workTree, '.git'), '/workspace/.git', 'readonly'),
    ...mount(localRepository, '/m2', isPrefetch ? 'writable' : 'readonly'),
    ...(reportsFolder === undefined ? [] : mount(reportsFolder, REPORTS_TARGET, 'writable')),
    ...['--entrypoint', 'timeout', SANDBOX_IMAGE, '--kill-after=10', String(timeoutSeconds)],
    ...command,
  ];
}

function mount(source: string, target: string, access: 'writable' | 'readonly'): readonly string[] {
  const options = ['type=bind', csvField(`source=${source}`), `target=${target}`];
  return ['--mount', [...options, ...(access === 'readonly' ? ['readonly'] : [])].join(',')];
}

/** Docker reads a mount as a line of CSV, so a comma in a path must not start another option. */
function csvField(text: string): string {
  return /[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
