import { loadConfig } from '../config/schema.ts';
import type { StopAnswer } from '../domain/ports/shift-lock.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { createShiftLock } from './container.ts';
import type { CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';

const OUTPUTS: Readonly<Record<StopAnswer, CommandOutput>> = {
  STOPPED: {
    lines: ['The shift has stopped. To go on with it: npm start -- shift'],
    exitCode: 0,
  },
  NOT_RUNNING: { lines: ['No shift runs'], exitCode: 0 },
  NO_ANSWER: {
    lines: [
      'The shift did not stop within 2 minutes; press Ctrl+C where it runs, or end its process',
    ],
    exitCode: 1,
  },
};

/** Asks the running shift to stop, exactly as Ctrl+C does, and waits until it has. */
export async function stopCommand(env: Environment, platform: Platform): Promise<CommandOutput> {
  const answer = await createShiftLock(loadConfig(env), platform).askToStop();
  return new Map(Object.entries(OUTPUTS)).get(answer) ?? OUTPUTS.NO_ANSWER;
}
