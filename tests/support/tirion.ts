import { fileURLToPath } from 'node:url';

import type { RunLog } from '../../src/domain/ports/run-log.ts';
import type {
  CommandRunner,
  ProcessRequest,
  ProcessResult,
} from '../../src/infrastructure/process/process-runner.ts';
import {
  TirionCliCodeFixer,
  type TirionCliCodeFixerOptions,
} from '../../src/infrastructure/tirion/tirion-cli-code-fixer.ts';
import { readText, writeText } from './harness-fs.ts';
import { ScriptedRunner } from './scripted-runner.ts';

/** The real fixed part of the prompt. */
export const INSTRUCTIONS = readText(
  fileURLToPath(new URL('../../src/agents/prompts/tirion-fix.md', import.meta.url)),
);

export const FIXER_DEFAULTS: TirionCliCodeFixerOptions = {
  repoPath: '/repo',
  instructions: INSTRUCTIONS,
  timeoutSeconds: 900,
  maxModelRequests: 50,
  maxUsdPerRequest: 0.005,
  maxRunUsd: 2,
  maxUntrustedTextChars: 4_000,
};

export function tirionFixer(
  runner: CommandRunner,
  runLog: RunLog,
  options: Partial<TirionCliCodeFixerOptions> = {},
): TirionCliCodeFixer {
  return new TirionCliCodeFixer(runner, runLog, { ...FIXER_DEFAULTS, ...options });
}

/** A result-json text as a finished run prints it; tests override only what they are about. */
export function tirionResult(overrides: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    schema_version: 1,
    session_id: 'sess_1',
    outcome: { status: 'completed' },
    exit_classification: 'success',
    model_steps: 3,
    stop_reason: 'end_turn',
    final_text: 'Removed the variable.',
    usage: { session: { estimated_usd_micros: 3510 }, turn: { estimated_usd_micros: 3510 } },
    ...overrides,
  });
}

/** What Tirion said in the first real dry run (2026-12-20), when fail-on-ask refused a request. */
const PERMISSION_ERROR =
  'non-interactive prompt requested permission; this permission needs an explicit non-interactive choice; --prompt-permission-mode allow-and-record allows this request once and records it, --prompt-permission-mode auto-approve-ask allows each request once without saving rules, and a matching PermissionRequest hook can answer the request';

/** The result of a run that fail-on-ask ended. It never names the tool that asked. */
export function permissionFailure(
  overrides: Readonly<Record<string, unknown>> = {},
): Partial<ProcessResult> {
  const stdout = tirionResult({
    outcome: { status: 'failed' },
    exit_classification: 'permission_fail',
    final_text: "I'm rerunning with write access to that path only.",
    error: PERMISSION_ERROR,
    ...overrides,
  });
  return { exitCode: 1, stdout };
}

/** A ScriptedRunner whose `sessions export` also writes `exported` to the file it is told to. */
export class ExportingRunner extends ScriptedRunner {
  readonly #exported: string;

  public constructor(exported: string, ...results: Partial<ProcessResult>[]) {
    super(...results);
    this.#exported = exported;
  }

  public override run(request: ProcessRequest): Promise<ProcessResult> {
    const path = exportPathOf(request);
    if (path !== undefined) {
      writeText(path, this.#exported);
    }
    return super.run(request);
  }
}

/** The file a `sessions export` writes to; undefined for any other call. */
export function exportPathOf({ args }: ProcessRequest): string | undefined {
  const outputAt = args.indexOf('--output');
  return outputAt === -1 ? undefined : args.at(outputAt + 1);
}

/** A session export with one `approval_requested` event for each tool. */
export function exportAsking(...tools: readonly string[]): string {
  const events = tools.map((tool) => ({ kind: 'approval_requested', payload: { tool } }));
  return JSON.stringify({ events });
}

/** A result or session export from tests/support/fixtures/tirion, as text. */
export function recordedResult(name: string): string {
  return readText(fileURLToPath(new URL(`./fixtures/tirion/${name}`, import.meta.url)));
}
