import { refuseUnsafe, resumeArguments, type Program } from './program.ts';

// A quote ends the shell's string, and cron reads % as the end of the command.
const UNSAFE = /['%\p{Cc}]/u;

/** The line for `crontab -e` that runs `resume` every 5 minutes. Cron itself gives a very short PATH. */
export function cronLine(program: Program, searchPath: string): string {
  refuseUnsafe(program, UNSAFE);
  const { node, folder } = program;
  const command = [node, ...resumeArguments(program)].map(quoted).join(' ');
  // A folder of PATH with such a character is left out rather than refused: the tools may be in the others.
  const folders = searchPath.split(':').filter((path) => !UNSAFE.test(path));
  const path = quoted(folders.join(':'));
  return `*/5 * * * * cd ${quoted(folder)} && PATH=${path} ${command} >/dev/null 2>&1`;
}

function quoted(text: string): string {
  return `'${text}'`;
}
