import { basename, dirname } from 'node:path';

import type { CodeFixer, FixOutcome, FixRequest } from '../../domain/ports/code-fixer.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { FixerRuns } from '../../domain/ports/shift-lock.ts';
import { parseJson } from '../json/parse-json.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { withTempFile } from '../process/temp-file.ts';
import { fixPrompt } from './fix-prompt.ts';
import { permissionFailure } from './permission-request.ts';
import { outcomeOf, tirionResultSchema } from './tirion-result.ts';
import { TirionSpend, type TirionSpendOptions } from './tirion-spend.ts';

/** How much longer we wait than Tirion's own timeout, so it can finish and report its cost. */
const EXTRA_WAIT_SECONDS = 60;

// What a fix does not need. A call to one of these can also ask for approval, and with fail-on-ask that
// ends the whole run.
const DENIED_TOOLS = [
  // Everything that can run a command, or open a session that can: the crew builds and tests itself.
  ...['shell', 'monitor', 'cargo_*', 'session_create'],
  // Without these, text in the code cannot send Tirion to the network.
  ...['mcp_*', 'web*', 'browser_*', 'computer_*'],
];

export interface TirionCliCodeFixerOptions extends TirionSpendOptions {
  readonly repoPath: string;
  /** The fixed part of the prompt (src/agents/prompts/tirion-fix.md). */
  readonly instructions: string;
  readonly timeoutSeconds: number;
  readonly maxUntrustedTextChars: number;
  /** A provider profile and a model of Tirion's; without them it uses its saved Build model. */
  readonly providerProfile?: string | undefined;
  readonly model?: string | undefined;
  /** Where each run is noted while it lasts, so that a crash of the crew does not hide it. */
  readonly fixerRuns?: FixerRuns | undefined;
}

/** Fixes an issue with one headless Tirion run (ARCHITECTURE.md §8.1) and logs what it cost. */
export class TirionCliCodeFixer implements CodeFixer {
  readonly #runner: CommandRunner;
  readonly #spend: TirionSpend;
  readonly #options: TirionCliCodeFixerOptions;

  public constructor(runner: CommandRunner, runLog: RunLog, options: TirionCliCodeFixerOptions) {
    this.#runner = runner;
    this.#spend = new TirionSpend(runLog, options);
    this.#options = options;
  }

  public fix(request: FixRequest): Promise<FixOutcome> {
    const { instructions, maxUntrustedTextChars, repoPath } = this.#options;
    const prompt = fixPrompt(instructions, request, maxUntrustedTextChars);
    return withTempFile('prompt.md', prompt, async (path) => {
      // The prompt's folder has a name of its own, and it is on Tirion's command line.
      const marker = basename(dirname(path));
      const forecast = await this.#spend.forecast();
      const run = await this.#run(path, marker, forecast.capUsd);
      const parse = parseJson(run.stdout, tirionResultSchema);
      // Before the outcome, which may be an error: the money is spent either way.
      await this.#spend.record({ task: request.task, marker, run, parse, forecast });
      refuseInterrupted('tirion', run);
      const outcome = outcomeOf(run, parse);
      return outcome.status === 'PERMISSION_REFUSED'
        ? permissionFailure(this.#runner, { repoPath, sessionId: outcome.sessionId })
        : outcome;
    });
  }

  async #run(
    promptPath: string,
    marker: string,
    capUsd: string | undefined,
  ): Promise<ProcessResult> {
    const { repoPath, timeoutSeconds, providerProfile, fixerRuns } = this.#options;
    await fixerRuns?.noteFixerRun(marker);
    const result = await this.#runner.run({
      command: 'tirion',
      args: this.#args(promptPath),
      cwd: repoPath,
      timeoutMs: (timeoutSeconds + EXTRA_WAIT_SECONDS) * 1000,
      // Not --build-provider-profile: that flag refuses a built-in profile with no saved record.
      env: {
        TIRION_BUILD_PROVIDER_PROFILE: providerProfile,
        TIRION_SESSION_COST_CAP_USD: capUsd,
      },
    });
    // Not after an error: a run that could not be killed is still there.
    await fixerRuns?.forgetFixerRun(marker);
    return result;
  }

  #args(promptPath: string): readonly string[] {
    const { repoPath, timeoutSeconds, maxModelRequests, model } = this.#options;
    return [
      ...['--cd', repoPath, '--mode', 'build', '--access', 'workspace'],
      ...['--prompt', `@${promptPath}`, '--prompt-permission-mode', 'fail-on-ask'],
      ...['--format', 'result-json', '--timeout', String(timeoutSeconds)],
      ...['--max-model-requests', String(maxModelRequests)],
      ...(model === undefined ? [] : ['--build-base-model', model]),
      ...DENIED_TOOLS.flatMap((pattern) => ['--deny-tool', pattern]),
      ...['--no-subagents', '--no-memory-auto-save'],
    ];
  }
}
