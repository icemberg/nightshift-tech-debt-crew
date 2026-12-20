import { readFileSync } from 'node:fs';

import { PermanentError } from '../domain/errors.ts';

export const AGENT_NAMES = ['scout', 'fixer', 'verifier', 'reporter'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/** The fixed part of an agent's prompt: the same text for every task, so a provider can cache it. */
export interface AgentPrompt {
  readonly version: string;
  readonly instructions: string;
}

const VERSION_LINE = /^Prompt version: (\d+)$/m;

/** Reads src/agents/prompts/<name>.md, which is reviewed like code and names its version. */
export function loadPrompt(name: AgentName): AgentPrompt {
  const file = new URL(`./prompts/${name}.md`, import.meta.url);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- one of four fixed names
  const instructions = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').trim();
  const version = VERSION_LINE.exec(instructions)?.[1];
  if (version === undefined) {
    throw new PermanentError('PROMPT_INVALID', `The prompt of the ${name} names no version`);
  }
  return Object.freeze({ version, instructions });
}
