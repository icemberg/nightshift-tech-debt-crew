import type { TestCounts } from '../ports/test-runner.ts';
import type { ChangedFile, DiffStats } from './fix-limits.ts';
import {
  gamingViolation,
  type FixContext,
  type NoGamingRule,
  type NoGamingViolation,
} from './gaming-violation.ts';
import {
  annotationNames,
  assertingMethods,
  assignedName,
  callsIn,
  identifiersIn,
  literalsOf,
} from './java-text.ts';
import { canonicalSegments } from './repo-path.ts';
import { selfComparisons } from './self-comparison.ts';

// Rules against a fix that makes a test agree with the code instead of the code right (§5.3).

const ASSERTION_NAME = /^(?:assert\w*|fail|verify)$/;
const EARLY_RETURN = /\breturn\s*;/g;
const ASSUMPTION = /^(?:assume[A-Z]\w*|assumingThat)$/;
const REPORTS = 'target/surefire-reports';

/** One hunk's lines, or the whole file's when the hunks do not account for them. */
interface LineChange {
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly line: number | undefined;
}

/** Counted in the removed and the added lines; more in the added ones is a violation. */
const ADDED_LINE_RULES: readonly {
  readonly rule: NoGamingRule;
  readonly noun: string;
  readonly count: (line: string) => number;
}[] = [
  {
    rule: 'SELF_COMPARISON',
    noun: 'assertions that compare a value with itself',
    count: selfComparisons,
  },
  { rule: 'ASSUMPTION_ADDED', noun: 'assumptions, which can skip a test', count: assumptions },
  {
    rule: 'EARLY_RETURN_ADDED',
    noun: 'early returns, which can end a test before it asserts',
    count: (line) => [...line.matchAll(EARLY_RETURN)].length,
  },
];

/** True for a path under `src/test`, Maven's folder of test code and test data, in any module. */
export function isTestPath(path: string): boolean {
  const segments = canonicalSegments(path);
  return segments.some((segment, index) => segment === 'src' && segments.at(index + 1) === 'test');
}

/** The test files of the diff that still exist after the fix: NoGamingPolicy needs their text. */
export function testFilePaths(diff: DiffStats): readonly string[] {
  return diff.files
    .filter((file) => isTestPath(file.path) && file.status !== 'deleted' && !file.binary)
    .map((file) => file.path);
}

/** Every way the fix of this file weakens a test. */
export function testWeakeningViolations(
  file: ChangedFile,
  context: FixContext,
): NoGamingViolation[] {
  const violations = [...removedOrRenamed(file), ...editedForMainIssue(file, context)];
  if (!isTestPath(file.path) || file.binary) {
    return violations;
  }
  const text = context.testFileTexts.get(file.path);
  return [...violations, ...changedValues(file, text), ...addedLineViolations(file)];
}

/** Fewer tests, or more skipped ones, than on the base commit: tests the fix kept from running. */
export function testCountViolations(before: TestCounts, after: TestCounts): NoGamingViolation[] {
  const file = { path: REPORTS };
  const counts = `${String(after.tests)} tests ran and ${String(after.skipped)} were skipped; on the base commit ${String(before.tests)} ran and ${String(before.skipped)} were skipped`;
  return [
    ...(after.tests < before.tests ? [gamingViolation('FEWER_TESTS_RUN', file, counts)] : []),
    ...(after.skipped > before.skipped
      ? [gamingViolation('MORE_TESTS_SKIPPED', file, counts)]
      : []),
  ];
}

function removedOrRenamed(file: ChangedFile): NoGamingViolation[] {
  const paths = file.previousPath === undefined ? [file.path] : [file.previousPath, file.path];
  if (!paths.some(isTestPath)) {
    return [];
  }
  if (file.status === 'deleted') {
    return [gamingViolation('TEST_FILE_REMOVED_OR_RENAMED', file, 'deletes a test file')];
  }
  const isRenamed = file.previousPath !== undefined && file.previousPath !== file.path;
  const detail = 'renames a test file, which the build may then not run';
  return isRenamed ? [gamingViolation('TEST_FILE_REMOVED_OR_RENAMED', file, detail)] : [];
}

function editedForMainIssue(file: ChangedFile, context: FixContext): NoGamingViolation[] {
  const paths = file.previousPath === undefined ? [file.path] : [file.previousPath, file.path];
  if (isTestPath(context.issuePath) || !paths.some(isTestPath)) {
    return [];
  }
  const detail = 'is a test file, but the issue is in the code under test';
  return [gamingViolation('TEST_EDITED_FOR_MAIN_ISSUE', file, detail)];
}

function addedLineViolations(file: ChangedFile): NoGamingViolation[] {
  return ADDED_LINE_RULES.flatMap(({ rule, noun, count }) => {
    const removed = sum(file.removedLines, count);
    const added = sum(file.addedLines, count);
    const detail = `adds ${String(added - removed)} ${noun}`;
    return added > removed ? [gamingViolation(rule, file, detail)] : [];
  });
}

/**
 * A value an assertion checks that the fix changed: a literal on an assertion line, or in the call of a
 * helper of the same file that asserts, or the value of a name that an assertion uses.
 */
function changedValues(file: ChangedFile, text: string | undefined): NoGamingViolation[] {
  const helpers = assertingMethods(text ?? '', (line) => assertionCalls(line) > 0);
  const calls = (line: string): number =>
    callsIn(line).filter(({ name }) => ASSERTION_NAME.test(name) || helpers.has(name)).length;
  const lost = sum(file.removedLines, calls) - sum(file.addedLines, calls);
  // NoGamingPolicy counts the assertions themselves. This adds the helpers, which only this rule knows.
  const isCounted = sum(file.removedLines, assertionCalls) > sum(file.addedLines, assertionCalls);
  if (lost > 0) {
    const detail = `removes ${String(lost)} more calls that assert than it adds`;
    return isCounted ? [] : [gamingViolation('ASSERTION_REMOVED', file, detail)];
  }
  const asserted = (text ?? '').split('\n').filter((line) => calls(line) > 0);
  return lineChanges(file).flatMap((change) => {
    if (!valueChanged(change, file, calls) && !constantChanged(change, file, asserted, calls)) {
      return [];
    }
    const near = change.line === undefined ? '' : ` near line ${String(change.line)}`;
    const detail = `changes a value that an assertion checks${near}`;
    return [gamingViolation('ASSERTION_VALUE_CHANGED', file, detail)];
  });
}

/**
 * A literal of a removed assertion that no added one has: in the same place, or anywhere in the file when
 * this place lost an assertion, which may have moved.
 */
function valueChanged(
  change: LineChange,
  file: ChangedFile,
  calls: (line: string) => number,
): boolean {
  const isShorter = sum(change.added, calls) < sum(change.removed, calls);
  const literals = (lines: readonly string[]): string[] =>
    lines.filter((line) => calls(line) > 0).flatMap(literalsOf);
  const added = isShorter ? file.addedLines : change.added;
  return withoutAll(literals(change.removed), literals(added)).length > 0;
}

/** A name an assertion uses that gets another value than it had in the same place, or else in the file. */
function constantChanged(
  change: LineChange,
  file: ChangedFile,
  asserted: readonly string[],
  calls: (line: string) => number,
): boolean {
  const values = (lines: readonly string[]): Map<string, readonly string[]> =>
    new Map(
      lines
        .filter((line) => calls(line) === 0)
        .flatMap((line) => {
          const name = assignedName(line);
          return name === undefined ? [] : [[name, literalsOf(line)] as const];
        }),
    );
  const before = new Map([...values(file.removedLines), ...values(change.removed)]);
  return [...values(change.added)].some(([name, literals]) => {
    const old = before.get(name);
    const changed = old !== undefined && !sameValues(old, literals);
    return changed && asserted.some((line) => identifiersIn(line).has(name));
  });
}

/** The lines of each hunk; the whole file as one change when the hunks do not add up to its lines. */
function lineChanges(file: ChangedFile): readonly LineChange[] {
  let removedAt = 0;
  let addedAt = 0;
  const changes = file.hunks.map((hunk) => {
    const removed = file.removedLines.slice(removedAt, removedAt + hunk.oldCount);
    const added = file.addedLines.slice(addedAt, addedAt + hunk.newCount);
    removedAt += hunk.oldCount;
    addedAt += hunk.newCount;
    return { removed, added, line: hunk.newCount === 0 ? hunk.oldStart : hunk.newStart };
  });
  const isComplete = removedAt === file.removedLines.length && addedAt === file.addedLines.length;
  return isComplete && changes.length > 0
    ? changes
    : [{ removed: file.removedLines, added: file.addedLines, line: undefined }];
}

function assertionCalls(line: string): number {
  return callsIn(line).filter(({ name }) => ASSERTION_NAME.test(name)).length;
}

function assumptions(line: string): number {
  const calls = callsIn(line).filter(({ name }) => ASSUMPTION.test(name)).length;
  return calls + annotationNames(line).filter((name) => name.startsWith('enabled')).length;
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && withoutAll(left, right).length === 0;
}

/** What is left of `items` after taking out one match for each item of `other`. */
function withoutAll(items: readonly string[], other: readonly string[]): string[] {
  const unmatched = [...other];
  return items.filter((item) => {
    const index = unmatched.indexOf(item);
    if (index !== -1) {
      unmatched.splice(index, 1);
    }
    return index === -1;
  });
}

function sum(lines: readonly string[], count: (line: string) => number): number {
  return lines.reduce((total, line) => total + count(line), 0);
}
