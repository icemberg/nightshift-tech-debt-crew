import { join, resolve } from 'node:path';

import { z } from 'zod';

import { isOutsideRepo } from '../../../src/domain/policies/repo-path.ts';
import {
  appendText,
  fileExists,
  readText,
  realPath,
  removeFile,
  writeText,
} from '../harness-fs.ts';

// Shared logic of fake-tirion, fake-gh, fake-mvn and fake-docker: each follows the rules of its scenario file,
// in order, and records every call. They run as plain `node` scripts, so this file keeps to
// erasable TypeScript and relative imports.

export const FAKE_BINS = ['tirion', 'gh', 'mvn', 'docker'] as const;

export type FakeBin = (typeof FAKE_BINS)[number];

/** Exit code when no rule matches the call. */
export const NO_RULE_EXIT_CODE = 2;

/** Exit code when a rule would write or delete a file outside the fake's folder. */
export const OUTSIDE_FOLDER_EXIT_CODE = 3;

const ruleSchema = z.strictObject({
  /** The call matches when its arguments start with these. */
  args: z.array(z.string()),
  /** How many calls this rule may answer; unlimited when absent. */
  times: z.int().positive().optional(),
  exitCode: z.int().min(0).max(255),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  /** Files to write, relative to the working folder (`--cd` for tirion). */
  writeFiles: z.record(z.string(), z.string()).optional(),
  deleteFiles: z.array(z.string()).optional(),
  /** How long the call takes after it has changed the files. */
  sleepMs: z.int().nonnegative().optional(),
});

export const scenarioSchema = z.strictObject({
  rules: z.array(ruleSchema),
  /** When no rule matches, the fake's own backend answers (gh: FakeGitHub), if it has one. */
  stateful: z.boolean().optional(),
});

export type FakeCliRule = z.infer<typeof ruleSchema>;
export type FakeCliScenario = z.infer<typeof scenarioSchema>;

export type FakeAnswer = Pick<FakeCliRule, 'exitCode' | 'stdout' | 'stderr'>;

/** Answers a call from state it keeps in the fakes' folder. */
export type FakeBackend = (argv: readonly string[], dir: string) => FakeAnswer;

export interface RuleChoice {
  readonly index: number;
  readonly rule: FakeCliRule;
}

const usedCountsSchema = z.array(z.int().nonnegative());

/** The first rule whose args are a prefix of argv and whose `times` are not used up. */
export function selectRule(
  scenario: FakeCliScenario,
  argv: readonly string[],
  usedCounts: readonly number[],
): RuleChoice | undefined {
  const index = scenario.rules.findIndex(
    (rule, ruleIndex) =>
      rule.args.every((arg, position) => argv.at(position) === arg) &&
      (rule.times === undefined || (usedCounts.at(ruleIndex) ?? 0) < rule.times),
  );
  const rule = index === -1 ? undefined : scenario.rules.at(index);
  return rule === undefined ? undefined : { index, rule };
}

/** The folder a fake's file changes apply to: tirion's `--cd` target, else the working folder. */
export function workingRoot(bin: FakeBin, argv: readonly string[], cwd: string): string {
  const cdAt = argv.indexOf('--cd');
  return bin === 'tirion' && cdAt !== -1 ? resolve(cwd, argv.at(cdAt + 1) ?? '.') : cwd;
}

/** The text of the file a call passes as its prompt (`--prompt @file`) or body (`--body-file`). */
export function inputFileOf(argv: readonly string[]): string | undefined {
  const bodyAt = argv.indexOf('--body-file');
  const promptAt = argv.indexOf('--prompt');
  const prompt = promptAt === -1 ? undefined : argv.at(promptAt + 1);
  const path = bodyAt === -1 ? prompt?.replace(/^@/, '') : argv.at(bodyAt + 1);
  return path !== undefined && fileExists(path) ? readText(path) : undefined;
}

/** Runs one fake call: records it, applies the matching rule and returns the exit code. */
export function runFakeCli(bin: FakeBin, argv: readonly string[], backend?: FakeBackend): number {
  const dir = process.env.FAKE_CLI_DIR ?? '';
  if (dir === '') {
    process.stderr.write(`fake ${bin}: FAKE_CLI_DIR is not set\n`);
    return NO_RULE_EXIT_CODE;
  }
  const cwd = process.cwd();
  // Recorded in canonical form: the process reports its folder as given, which on Windows CI is
  // an 8.3 short path (RUNNER~1), so the same folder could otherwise be recorded two ways.
  const record = { bin, args: argv, cwd: realPath(cwd), input: inputFileOf(argv) };
  appendText(join(dir, 'calls.jsonl'), `${JSON.stringify(record)}\n`);
  const scenario = readScenario(dir, bin);
  const choice = selectRule(scenario, argv, readUsedCounts(dir, bin));
  if (choice === undefined && scenario.stateful === true && backend !== undefined) {
    return print(backend(argv, dir));
  }
  if (choice === undefined) {
    process.stderr.write(`fake ${bin}: no scenario rule matches ${JSON.stringify(argv)}\n`);
    return NO_RULE_EXIT_CODE;
  }
  writeText(
    usedCountsPath(dir, bin),
    JSON.stringify(countUse(readUsedCounts(dir, bin), choice.index)),
  );
  const refusal = applyFileChanges(choice.rule, workingRoot(bin, argv, cwd));
  if (refusal !== undefined) {
    process.stderr.write(`fake ${bin}: ${refusal}\n`);
    return OUTSIDE_FOLDER_EXIT_CODE;
  }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, choice.rule.sleepMs ?? 0);
  return print(choice.rule);
}

function print(answer: FakeAnswer): number {
  process.stdout.write(answer.stdout ?? '');
  process.stderr.write(answer.stderr ?? '');
  return answer.exitCode;
}

export function scenarioPath(dir: string, bin: FakeBin): string {
  return join(dir, `${bin}.scenario.json`);
}

function usedCountsPath(dir: string, bin: FakeBin): string {
  return join(dir, `${bin}.used.json`);
}

function readScenario(dir: string, bin: FakeBin): FakeCliScenario {
  const path = scenarioPath(dir, bin);
  return fileExists(path) ? scenarioSchema.parse(JSON.parse(readText(path))) : { rules: [] };
}

function readUsedCounts(dir: string, bin: FakeBin): readonly number[] {
  const path = usedCountsPath(dir, bin);
  return fileExists(path) ? usedCountsSchema.parse(JSON.parse(readText(path))) : [];
}

function countUse(usedCounts: readonly number[], index: number): number[] {
  const length = Math.max(usedCounts.length, index + 1);
  return Array.from({ length }, (_, i) => (usedCounts.at(i) ?? 0) + (i === index ? 1 : 0));
}

/** Applies the rule's file changes; returns why it refused, or undefined when it applied them. */
function applyFileChanges(rule: FakeCliRule, root: string): string | undefined {
  const writes = Object.entries(rule.writeFiles ?? {});
  const deletes = rule.deleteFiles ?? [];
  const outside = [...writes.map(([path]) => path), ...deletes].find((path) => isOutsideRepo(path));
  if (outside !== undefined) {
    return `refusing to touch ${JSON.stringify(outside)}, which is outside ${JSON.stringify(root)}`;
  }
  for (const [path, content] of writes) {
    writeText(join(root, path), content);
  }
  for (const path of deletes) {
    removeFile(join(root, path));
  }
  return undefined;
}
