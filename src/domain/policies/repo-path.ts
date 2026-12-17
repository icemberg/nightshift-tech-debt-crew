// Path rules shared by the issue specs and FixLimits. Paths come from SonarQube and git on either
// OS, so `\` and `/` are both separators, and names compare without case (the stricter choice).

const DRIVE_LETTER = /^[a-z]:/i;

/** Repo-relative path with `/` separators, and no empty, `.` or resolved `..` segments. */
export function normalizeRepoPath(path: string): string {
  return resolvedSegments(path).join('/');
}

/** Lower-case segments of the normalized path, for comparisons. */
export function canonicalSegments(path: string): readonly string[] {
  return resolvedSegments(path).map((segment) => segment.toLowerCase());
}

/**
 * True for anything that is not a file inside the repository: absolute paths, drive letters, UNC
 * paths, `..` that climbs above the root, and paths that name the root itself.
 */
export function isOutsideRepo(path: string): boolean {
  const slashed = path.replaceAll('\\', '/');
  if (slashed.startsWith('/') || DRIVE_LETTER.test(slashed)) {
    return true;
  }
  let depth = 0;
  for (const segment of slashed.split('/')) {
    depth += depthChange(segment);
    if (depth < 0) {
      return true;
    }
  }
  return depth === 0;
}

/** True when the path is the prefix itself or lies under it, matching whole segments. */
export function isUnderPrefix(path: string, prefix: string): boolean {
  const prefixSegments = canonicalSegments(prefix);
  const pathSegments = canonicalSegments(path);
  return (
    prefixSegments.length > 0 &&
    prefixSegments.every((segment, index) => pathSegments.at(index) === segment)
  );
}

function resolvedSegments(path: string): string[] {
  const segments: string[] = [];
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    if (segment === '..') {
      segments.pop();
    } else if (segment !== '' && segment !== '.') {
      segments.push(segment);
    }
  }
  return segments;
}

function depthChange(segment: string): number {
  if (segment === '..') {
    return -1;
  }
  return segment === '' || segment === '.' ? 0 : 1;
}
