import type { ChangedFile } from './fix-limits.ts';

export const NO_GAMING_RULES = [
  'SUPPRESSION_ADDED',
  'TEST_DISABLED',
  'TEST_REMOVED',
  'ASSERTION_REMOVED',
  'SYMLINK',
  'SUBMODULE',
  'ASSERTION_VALUE_CHANGED',
  'SELF_COMPARISON',
  'ASSUMPTION_ADDED',
  'EARLY_RETURN_ADDED',
  'TEST_FILE_REMOVED_OR_RENAMED',
  'TEST_EDITED_FOR_MAIN_ISSUE',
  'FEWER_TESTS_RUN',
  'MORE_TESTS_SKIPPED',
] as const;

export type NoGamingRule = (typeof NO_GAMING_RULES)[number];

export interface NoGamingViolation {
  readonly rule: NoGamingRule;
  readonly path: string;
  readonly detail: string;
}

/** What NoGamingPolicy needs to know besides the diff. */
export interface FixContext {
  /** The file of the issue, as SonarQube names it. */
  readonly issuePath: string;
  /** The text after the fix of each changed test file that still exists, by its path in the diff. */
  readonly testFileTexts: ReadonlyMap<string, string>;
}

/** A violation whose detail starts with the quoted path. The detail never holds a line's own text. */
export function gamingViolation(
  rule: NoGamingRule,
  file: Pick<ChangedFile, 'path'>,
  text: string,
): NoGamingViolation {
  return Object.freeze({ rule, path: file.path, detail: `${JSON.stringify(file.path)} ${text}` });
}
