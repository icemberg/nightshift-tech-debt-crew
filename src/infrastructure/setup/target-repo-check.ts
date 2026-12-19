import { PermanentError } from '../../domain/errors.ts';
import { GitCli } from '../git/git-cli.ts';
import { REMOTE } from '../git/git-repository.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import type { SetupCheck } from './setup-check.ts';

const SCP_ADDRESS = /^[\w.-]+@github\.com:(.+)$/i;
const SLUG = /^[\w.-]+\/[\w.-]+$/;
const GITHUB_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'ssh:']);

export interface TargetRepoCheckOptions {
  readonly repoPath: string;
  /** The repository pull requests go to, as `owner/repo`. */
  readonly repoSlug: string;
}

/** The target is the root of a git clone that fetches from and pushes to the configured repository. */
export function targetRepoCheck(
  runner: CommandRunner,
  { repoPath, repoSlug }: TargetRepoCheckOptions,
): SetupCheck {
  const git = new GitCli({ runner, repoPath });
  return {
    name: 'target repository',
    run: async () => {
      await assertCloneRoot(git);
      const fetchAddress = await git.local(['remote', 'get-url', REMOTE]);
      const pushAddresses = await git.local(['remote', 'get-url', '--push', '--all', REMOTE]);
      assertPointsTo(repoSlug, 'fetches from', fetchAddress);
      for (const address of pushAddresses.trim().split('\n')) {
        assertPointsTo(repoSlug, 'pushes to', address);
      }
      return `${repoPath} is a clone of ${repoSlug}`;
    },
  };
}

/** The `owner/repo` of a GitHub address over HTTPS or SSH; undefined for any other address. */
export function githubSlugOf(address: string): string | undefined {
  const path = SCP_ADDRESS.exec(address)?.[1] ?? githubUrlPath(address);
  const slug = path
    ?.replace(/^\//, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '');
  return slug !== undefined && SLUG.test(slug) ? slug : undefined;
}

function githubUrlPath(address: string): string | undefined {
  if (!URL.canParse(address)) {
    return undefined;
  }
  const { protocol, hostname, pathname } = new URL(address);
  const isGitHub = GITHUB_PROTOCOLS.has(protocol) && hostname.toLowerCase() === 'github.com';
  return isGitHub ? pathname : undefined;
}

/** A folder inside another clone would make the crew clean and commit in that clone. */
async function assertCloneRoot(git: GitCli): Promise<void> {
  const output = await git.local(['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  const [isInside, prefix] = output.split('\n');
  if (isInside !== 'true' || prefix !== '') {
    throw new PermanentError(
      'TARGET_REPO_NOT_ROOT',
      'TARGET_REPO_PATH is not the top folder of a git clone',
    );
  }
}

/** The address itself stays out of the error: it can hold a token. */
function assertPointsTo(repoSlug: string, does: string, address: string): void {
  const slug = githubSlugOf(address.trim());
  if (slug?.toLowerCase() !== repoSlug.toLowerCase()) {
    const found = slug ?? 'an address that is not a GitHub repository';
    throw new PermanentError(
      'TARGET_REPO_MISMATCH',
      `${REMOTE} ${does} ${found}, not TARGET_REPO_SLUG (${repoSlug})`,
    );
  }
}
