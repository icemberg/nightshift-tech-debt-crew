import { FixLimitsExceededError } from '../errors.ts';
import { canonicalSegments, isOutsideRepo, isUnderPrefix } from './repo-path.ts';

export const CHANGED_FILE_KINDS = ['regular', 'symlink', 'submodule'] as const;

export type ChangedFileKind = (typeof CHANGED_FILE_KINDS)[number];

export const CHANGE_STATUSES = ['added', 'modified', 'deleted', 'renamed'] as const;

export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

/**
 * One hunk of a diff with no context lines, numbered as git numbers it. A side with no lines starts at the
 * line before the gap, so `oldStart` of an insertion is the last old line above it (0 at the top).
 */
export interface Hunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}

/**
 * One file in the real diff after Tirion ran. The line texts are required, not optional, so an
 * adapter that leaves them out fails to compile instead of letting NoGamingPolicy pass unchecked.
 */
export interface ChangedFile {
  readonly path: string;
  /** The old path when the file was renamed or moved. */
  readonly previousPath?: string | undefined;
  readonly status: ChangeStatus;
  readonly kind: ChangedFileKind;
  readonly linesAdded: number;
  readonly linesDeleted: number;
  /** Text of each added line, without the diff's `+`. Empty for a binary file. */
  readonly addedLines: readonly string[];
  /** Text of each removed line, without the diff's `-`. Empty for a binary file. */
  readonly removedLines: readonly string[];
  /**
   * Where the lines changed, in order. Hunk by hunk, the counts add up to `removedLines` and `addedLines`,
   * so the lines of each hunk can be told apart. Empty for a binary file.
   */
  readonly hunks: readonly Hunk[];
  readonly binary: boolean;
}

export interface DiffStats {
  readonly files: readonly ChangedFile[];
}

export const FIX_LIMIT_RULES = [
  'TOO_MANY_FILES',
  'TOO_MANY_LINES',
  'OUTSIDE_REPO',
  'FORBIDDEN_PATH',
  'EXCLUDED_PATH',
  'BINARY_FILE',
] as const;

export type FixLimitRule = (typeof FIX_LIMIT_RULES)[number];

export interface FixLimitViolation {
  readonly rule: FixLimitRule;
  readonly detail: string;
}

export interface FixLimitsOptions {
  readonly maxFiles: number;
  readonly maxLines: number;
  readonly excludedPaths: readonly string[];
}

// Build files, CI config, git internals and settings, SonarQube config and secrets: never changed by a
// fix, in any directory. Names are lower case; paths compare without case. A `.gitignore` could hide a
// new file from the diff, and a `.gitattributes` could make git run a filter on the files.
const FORBIDDEN_FILE_NAMES: ReadonlySet<string> = new Set([
  'pom.xml',
  '.gitignore',
  '.gitattributes',
  'sonar-project.properties',
  '.sonarcloud.properties',
  'mvnw',
  'mvnw.cmd',
  '.gitlab-ci.yml',
  'jenkinsfile',
  '.gitmodules',
  '.env',
]);
const FORBIDDEN_DIRECTORIES: ReadonlySet<string> = new Set(['.mvn', '.github', '.git']);
const ENV_FILE_PREFIX = '.env.';

/**
 * Hard limits on what one fix may change (ARCHITECTURE.md §5.3), checked against the real diff.
 * A fix over the limits is rejected, never trimmed.
 */
export class FixLimits {
  readonly #options: FixLimitsOptions;

  public constructor(options: FixLimitsOptions) {
    this.#options = Object.freeze({
      ...options,
      excludedPaths: Object.freeze([...options.excludedPaths]),
    });
  }

  /** Every violation in the diff; empty when the fix is within the limits. */
  public check(diff: DiffStats): readonly FixLimitViolation[] {
    const fileViolations = diff.files.flatMap((file) => this.#fileViolations(file));
    return Object.freeze([...this.#sizeViolations(diff), ...fileViolations]);
  }

  /** @throws FixLimitsExceededError listing every violation, when there is any. */
  public assertWithin(diff: DiffStats): void {
    const violations = this.check(diff);
    if (violations.length > 0) {
      throw new FixLimitsExceededError(violations);
    }
  }

  #sizeViolations(diff: DiffStats): FixLimitViolation[] {
    const { maxFiles, maxLines } = this.#options;
    const files = diff.files.length;
    const lines = diff.files.reduce((sum, file) => sum + file.linesAdded + file.linesDeleted, 0);
    const violations: FixLimitViolation[] = [];
    if (files > maxFiles) {
      const detail = `${String(files)} files changed; the limit is ${String(maxFiles)}`;
      violations.push({ rule: 'TOO_MANY_FILES', detail });
    }
    if (lines > maxLines) {
      const detail = `${String(lines)} lines changed; the limit is ${String(maxLines)}`;
      violations.push({ rule: 'TOO_MANY_LINES', detail });
    }
    return violations;
  }

  #fileViolations(file: ChangedFile): FixLimitViolation[] {
    const paths = file.previousPath === undefined ? [file.path] : [file.previousPath, file.path];
    const violations = paths.flatMap((path) => this.#pathViolations(path));
    if (file.binary) {
      violations.push({ rule: 'BINARY_FILE', detail: `${JSON.stringify(file.path)} is binary` });
    }
    return violations;
  }

  #pathViolations(path: string): FixLimitViolation[] {
    const quoted = JSON.stringify(path);
    if (isOutsideRepo(path)) {
      return [{ rule: 'OUTSIDE_REPO', detail: `${quoted} is outside the repository` }];
    }
    if (isForbiddenPath(path)) {
      const detail = `${quoted} is a build, CI, git, SonarQube or secret file`;
      return [{ rule: 'FORBIDDEN_PATH', detail }];
    }
    if (this.#options.excludedPaths.some((prefix) => isUnderPrefix(path, prefix))) {
      return [{ rule: 'EXCLUDED_PATH', detail: `${quoted} is under EXCLUDED_PATHS` }];
    }
    return [];
  }
}

function isForbiddenPath(path: string): boolean {
  const segments = canonicalSegments(path);
  const fileName = segments.at(-1) ?? '';
  return (
    FORBIDDEN_FILE_NAMES.has(fileName) ||
    fileName.startsWith(ENV_FILE_PREFIX) ||
    segments.some((segment) => FORBIDDEN_DIRECTORIES.has(segment))
  );
}
