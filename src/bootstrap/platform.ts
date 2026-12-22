import { fileURLToPath } from 'node:url';

import type { ModelFactory } from '../agents/vendor-model.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { Program } from '../infrastructure/autostart/program.ts';
import type { HttpSender } from '../infrastructure/http/http-client.ts';
import type { CommandRunner } from '../infrastructure/process/process-runner.ts';
import type { ShutDown } from './shut-down.ts';

/** What the crew needs of the machine it runs on. It works without valid settings. */
export interface Platform {
  readonly runner: CommandRunner;
  readonly clock: Clock;
  /** The time zone of the machine, such as `Asia/Kolkata`: what a person reads is in local time. */
  readonly timeZone: string;
  /** Posts to the Discord webhook. In tests it only records what it would post. */
  readonly sender: HttpSender;
  /** SonarQube Cloud, or a stub server in tests. */
  readonly sonarUrl: string;
  /** The API of aicredits, or a stub server in tests. */
  readonly aicreditsUrl: string;
  /** The vendor of each model, or a scripted model in tests. */
  readonly createModel: ModelFactory;
  /** Replaces RECOVER_STALE_AFTER_MS, so that a test need not wait a minute after a crash. */
  readonly recoverStaleAfterMs?: number;
  /** Stops everything the runner started, then ends the process. */
  readonly shutDown: ShutDown;
  /** Undefined when the machine does not say. */
  readonly isOnMainsPower: () => Promise<boolean | undefined>;
  readonly program: Program;
}

/** How this process was started. */
export function thisProgram(): Program {
  return Object.freeze({
    os: process.platform,
    node: process.execPath,
    args: process.execArgv,
    script: fileURLToPath(new URL('./main.ts', import.meta.url)),
    folder: process.cwd(),
  });
}
