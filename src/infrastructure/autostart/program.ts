import { PermanentError } from '../../domain/errors.ts';

/** How this process was started, so that the system can start `resume` in the same way. */
export interface Program {
  readonly os: NodeJS.Platform;
  /** The path of node. */
  readonly node: string;
  /** The arguments of node itself, such as `--env-file=.env`. */
  readonly args: readonly string[];
  readonly script: string;
  /** The working folder, from which the paths above count. */
  readonly folder: string;
}

/** The arguments after `node` that take up a shift again. */
export function resumeArguments({ args, script }: Program): readonly string[] {
  return [...args, script, 'resume'];
}

/** @throws PermanentError AUTOSTART_UNSAFE_PATH when a path or an argument matches `unsafe`. */
export function refuseUnsafe(program: Program, unsafe: RegExp): void {
  const { node, folder } = program;
  const found = [node, folder, ...resumeArguments(program)].find((text) => unsafe.test(text));
  if (found !== undefined) {
    const message = `The system would read ${JSON.stringify(found)} as something else, so autostart cannot use it; move the crew to a path without such characters`;
    throw new PermanentError('AUTOSTART_UNSAFE_PATH', message);
  }
}
