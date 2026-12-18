import { FixGamingError } from '../errors.ts';
import type { ChangedFile, DiffStats } from './fix-limits.ts';

export const NO_GAMING_RULES = [
  'SUPPRESSION_ADDED',
  'TEST_DISABLED',
  'TEST_REMOVED',
  'ASSERTION_REMOVED',
  'SYMLINK',
  'SUBMODULE',
] as const;

export type NoGamingRule = (typeof NO_GAMING_RULES)[number];

export interface NoGamingViolation {
  readonly rule: NoGamingRule;
  readonly path: string;
  readonly detail: string;
}

interface SuppressionMarker {
  readonly name: string;
  readonly pattern: RegExp;
}

// Strict on purpose (TESTING.md §5.3): any case, anywhere in an added line, strings and comments
// included. A false hit sends the fix to a human, which is the safe outcome.
const SUPPRESSION_MARKERS: readonly SuppressionMarker[] = [
  { name: 'NOSONAR', pattern: /nosonar/i },
  { name: '@SuppressWarnings', pattern: /suppresswarnings/i },
  { name: '@SuppressFBWarnings', pattern: /suppressfbwarnings/i },
];

// An annotation and its (possibly qualified) name, e.g. `@org.junit.Ignore`. The two character
// classes do not overlap, so matching is linear.
const ANNOTATION = /@\s*([\w.]+)/g;

// JUnit 4/5 annotations that each declare a test: `@Test`, `@ParameterizedTest`, `@RepeatedTest`,
// `@TestFactory`, `@TestTemplate`. Lower case, as annotationNames returns them.
const TEST_ANNOTATIONS: ReadonlySet<string> = new Set([
  'test',
  'parameterizedtest',
  'repeatedtest',
  'testfactory',
  'testtemplate',
]);

// Assertion calls, case-sensitive and whole-word: assertEquals(, assertThat(, fail(, verify(...
// `\w*` and `\s*` match disjoint characters, so there is no backtracking between them.
const ASSERTION_CALLS: readonly RegExp[] = [/\bassert\w*\s*\(/g, /\bfail\s*\(/g, /\bverify\s*\(/g];

/**
 * A fix must remove the problem, not hide it from the checks (ARCHITECTURE.md §5.3). Checked
 * against the added and removed lines of the real diff; any hit rejects the fix. Details name the
 * path, the marker and the line number, never the line's own (untrusted) text.
 */
export class NoGamingPolicy {
  /** Every violation in the diff, in file order; empty when the fix plays fair. */
  public check(diff: DiffStats): readonly NoGamingViolation[] {
    return Object.freeze(diff.files.flatMap(fileViolations));
  }

  /** @throws FixGamingError listing every violation, when there is any. */
  public assertWithin(diff: DiffStats): void {
    const violations = this.check(diff);
    if (violations.length > 0) {
      throw new FixGamingError(violations);
    }
  }
}

function fileViolations(file: ChangedFile): NoGamingViolation[] {
  return [
    ...kindViolations(file),
    ...file.addedLines.flatMap((line, index) => addedLineViolations(file, line, index + 1)),
    ...countDrop(file, 'TEST_REMOVED', 'test annotations', testAnnotationCount),
    ...countDrop(file, 'ASSERTION_REMOVED', 'assertion calls', assertionCallCount),
  ];
}

function kindViolations(file: ChangedFile): NoGamingViolation[] {
  if (file.kind === 'symlink') {
    return [violation('SYMLINK', file, 'is a symlink, which can point outside the repository')];
  }
  if (file.kind === 'submodule') {
    const detail = 'is a submodule change, which can point outside the repository';
    return [violation('SUBMODULE', file, detail)];
  }
  return [];
}

function addedLineViolations(
  file: ChangedFile,
  line: string,
  lineNumber: number,
): NoGamingViolation[] {
  const where = `on added line ${String(lineNumber)}`;
  const suppressions = SUPPRESSION_MARKERS.filter((marker) => marker.pattern.test(line)).map(
    (marker) => violation('SUPPRESSION_ADDED', file, `adds ${marker.name} ${where}`),
  );
  const disabled = annotationNames(line)
    .filter(isTestDisabling)
    .map((name) => {
      const marker = name === 'ignore' ? '@Ignore' : '@Disabled';
      return violation('TEST_DISABLED', file, `adds ${marker} ${where}`);
    });
  return [...suppressions, ...disabled];
}

/** Rejects the file when its removed lines hold more of something than its added lines. */
function countDrop(
  file: ChangedFile,
  rule: NoGamingRule,
  noun: string,
  count: (lines: readonly string[]) => number,
): NoGamingViolation[] {
  const removed = count(file.removedLines);
  const added = count(file.addedLines);
  if (removed <= added) {
    return [];
  }
  const detail = `removes ${String(removed)} ${noun} and adds only ${String(added)}`;
  return [violation(rule, file, detail)];
}

function testAnnotationCount(lines: readonly string[]): number {
  return lines.reduce(
    (sum, line) => sum + annotationNames(line).filter((name) => TEST_ANNOTATIONS.has(name)).length,
    0,
  );
}

function assertionCallCount(lines: readonly string[]): number {
  return lines.reduce(
    (sum, line) =>
      sum +
      ASSERTION_CALLS.reduce((calls, pattern) => calls + [...line.matchAll(pattern)].length, 0),
    0,
  );
}

/** The simple names of the annotations in a line, lower case: `@org.junit.Ignore` -> `ignore`. */
function annotationNames(line: string): string[] {
  return [...line.matchAll(ANNOTATION)].map((match) => {
    const name = match[1] ?? '';
    return name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  });
}

/** `@Disabled`, JUnit 5's `@DisabledOnOs`, `@DisabledIf…` and the like, or JUnit 4's `@Ignore`. */
function isTestDisabling(name: string): boolean {
  return name.startsWith('disabled') || name === 'ignore';
}

function violation(rule: NoGamingRule, file: ChangedFile, text: string): NoGamingViolation {
  return Object.freeze({ rule, path: file.path, detail: `${JSON.stringify(file.path)} ${text}` });
}
