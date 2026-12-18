import { extname } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';

// Characters that cmd.exe, or a launcher that expands its arguments again (mvn.cmd does), may act on
// even inside quotes. There is no escaping that survives every launcher, so they are refused.
const UNSAFE_CHARACTERS = /[%"!&|<>^\p{Cc}]/u;

// cmd.exe cuts off at 8,191 characters, and a launcher adds its own program and options to ours.
const MAX_COMMAND_LINE_CHARS = 6_000;

/** True for a batch file, which Windows can only run through cmd.exe. */
export function isBatchLauncher(file: string, platform = process.platform): boolean {
  return platform === 'win32' && ['.bat', '.cmd'].includes(extname(file).toLowerCase());
}

/**
 * The arguments for `cmd.exe`, passed verbatim, that run a batch launcher with exactly `args`. This is
 * the only place that builds a command line; callers always pass an array.
 *
 * @throws PermanentError UNSAFE_ARGUMENT for text cmd.exe could act on, naming only its position.
 * @throws PermanentError COMMAND_TOO_LONG when cmd.exe could not take the whole line.
 */
export function batchLauncherArgs(launcher: string, args: readonly string[]): readonly string[] {
  assertSafe(launcher, 'The launcher path');
  for (const [index, arg] of args.entries()) {
    assertSafe(arg, `Argument ${String(index + 1)}`);
  }
  const line = [launcher, ...args].map(quoted).join(' ');
  if (line.length > MAX_COMMAND_LINE_CHARS) {
    throw new PermanentError('COMMAND_TOO_LONG', 'The command line is too long for cmd.exe', {
      context: { length: line.length, maximum: MAX_COMMAND_LINE_CHARS },
    });
  }
  // /d skips AutoRun commands, /v:off keeps `!` literal, and /s strips only the outer quotes.
  return ['/d', '/v:off', '/s', '/c', `"${line}"`];
}

function assertSafe(text: string, subject: string): void {
  if (UNSAFE_CHARACTERS.test(text)) {
    throw new PermanentError(
      'UNSAFE_ARGUMENT',
      `${subject} has a character that cmd.exe could act on; it was not run`,
    );
  }
}

/** Quoted for the Windows argument rules: backslashes before the closing quote must be doubled. */
function quoted(text: string): string {
  let end = text.length;
  while (text.charAt(end - 1) === '\\') {
    end -= 1;
  }
  return `"${text}${text.slice(end)}"`;
}
