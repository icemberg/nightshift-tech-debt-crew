import { fileURLToPath } from 'node:url';

import type { RunLog } from '../../src/domain/ports/run-log.ts';
import type { CommandRunner } from '../../src/infrastructure/process/process-runner.ts';
import {
  TirionCliCodeFixer,
  type TirionCliCodeFixerOptions,
} from '../../src/infrastructure/tirion/tirion-cli-code-fixer.ts';
import { readText } from './harness-fs.ts';

/** The real fixed part of the prompt. */
export const INSTRUCTIONS = readText(
  fileURLToPath(new URL('../../src/agents/prompts/tirion-fix.md', import.meta.url)),
);

export const FIXER_DEFAULTS: TirionCliCodeFixerOptions = {
  repoPath: '/repo',
  instructions: INSTRUCTIONS,
  timeoutSeconds: 900,
  maxModelRequests: 50,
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

/** A result from tests/support/fixtures/tirion, as text. */
export function recordedResult(name: string): string {
  return readText(fileURLToPath(new URL(`./fixtures/tirion/${name}`, import.meta.url)));
}
