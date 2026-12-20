import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import type { FixOutcome } from '../../domain/ports/code-fixer.ts';
import { parseJson } from '../json/parse-json.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';

const EXPORT_TIMEOUT_MS = 60_000;

/** Anything else may be a flag on our command line, or a sentence on its way to the next prompt. */
const PLAIN_NAME = /^\w[\w.-]{0,99}$/;

/** The fields we use of what `tirion sessions export` writes; it has many more. */
const sessionExportSchema = z.object({
  events: z.array(z.object({ kind: z.string(), payload: z.unknown().optional() })),
});

type SessionEvent = z.infer<typeof sessionExportSchema>['events'][number];

const requestSchema = z.object({ tool: z.string() });
const deniedSchema = z.object({
  tool_result: z.object({ tool_name: z.string(), status: z.literal('Denied') }),
});

export interface RefusedRun {
  readonly repoPath: string;
  readonly sessionId: string | null | undefined;
}

/**
 * The outcome of a run that asked for a permission. Its result does not name the tool, only the record
 * of its session does. Tirion's advice on permission modes is left out: it would mislead the next attempt.
 *
 * @throws PermanentError INTERRUPTED when the crew stops while the session is read.
 */
export async function permissionFailure(
  runner: CommandRunner,
  { repoPath, sessionId }: RefusedRun,
): Promise<FixOutcome> {
  const tool = await toolOrSession(runner, repoPath, plainName(sessionId));
  return Object.freeze({ status: 'FAILED', summary: `tirion asked for permission: ${tool}` });
}

async function toolOrSession(
  runner: CommandRunner,
  repoPath: string,
  session: string | undefined,
): Promise<string> {
  if (session === undefined) {
    return 'unknown tool (no session id)';
  }
  const exported = await exportSession(runner, repoPath, session);
  const parse = parseJson(exported, sessionExportSchema);
  const tool = parse.ok ? askingTool(parse.value.events) : undefined;
  return tool ?? `unknown tool (session ${session})`;
}

/** The session as JSON, or an empty text when Tirion did not export it. Calls no model. */
function exportSession(runner: CommandRunner, repoPath: string, session: string): Promise<string> {
  return withTempFolder(async (folder) => {
    const path = join(folder, 'session.json');
    const run = await runner.run({
      command: 'tirion',
      args: ['sessions', 'export', session, '--output', path],
      cwd: repoPath,
      timeoutMs: EXPORT_TIMEOUT_MS,
    });
    refuseInterrupted('tirion', run);
    if (run.status !== 'EXITED' || run.exitCode !== 0) {
      return '';
    }
    // A missing file is reported like any other failed export: the feedback then names the session.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixed name in our own new temp folder
    return readFile(path, 'utf8').catch(() => '');
  });
}

/** The tool of the last request for approval or, when none was recorded, of the last denied call. */
function askingTool(events: readonly SessionEvent[]): string | undefined {
  const asked = events
    .filter(({ kind }) => kind === 'approval_requested')
    .map(({ payload }) => requestSchema.safeParse(payload).data?.tool);
  const denied = events
    .map(({ payload }) => deniedSchema.safeParse(payload).data?.tool_result.tool_name)
    .filter((tool) => tool !== undefined);
  return plainName(asked.at(-1) ?? denied.at(-1));
}

function plainName(name: string | null | undefined): string | undefined {
  return typeof name === 'string' && PLAIN_NAME.test(name) ? name : undefined;
}
