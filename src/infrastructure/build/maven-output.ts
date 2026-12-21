import type { ProcessResult } from '../process/process-runner.ts';

/** No questions, and no progress lines in the output. */
export const MAVEN_ARGS: readonly string[] = ['--batch-mode', '--no-transfer-progress'];

const ERROR_PREFIX = '[ERROR]';

/**
 * The build output with its error lines repeated at the top: the caller keeps only the start of a
 * long text, and Maven says what went wrong at the end.
 */
export function errorsFirst(result: ProcessResult): string {
  const output = fullOutput(result);
  const errors = errorLines(output);
  return errors.length === 0 ? output : `${errors.join('\n')}\n\nFull output:\n${output}`;
}

/** The first error Maven printed, or everything it printed when there is none. */
export function firstError(result: ProcessResult): string {
  const output = fullOutput(result);
  return errorLines(output)[0]?.slice(ERROR_PREFIX.length).trim() ?? output;
}

function fullOutput({ stdout, stderr }: ProcessResult): string {
  return [stdout, stderr].filter((text) => text !== '').join('\n');
}

function errorLines(output: string): readonly string[] {
  return output.split(/\r?\n/).filter((line) => line.startsWith(ERROR_PREFIX));
}
