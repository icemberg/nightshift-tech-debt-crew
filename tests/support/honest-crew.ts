import { z } from 'zod';

import type { ScriptedTurn } from './scripted-model-server.ts';

// A scripted model that plays every agent well. It answers from the conversation alone, so it also plays a
// night that was killed and resumed. Erasable TypeScript only: shift-process.ts runs it with plain node.

const requestSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).default([]),
});

export interface AgentRequest {
  /** The title of the fixed prompt: Scout, Fixer, Verifier or Reporter. */
  readonly agent: string;
  /** The text of each tool result so far. */
  readonly results: readonly string[];
  readonly tools: readonly string[];
  /** Everything the request holds, the model's own earlier words included. */
  readonly text: string;
}

export function readRequest(body: unknown): AgentRequest {
  const { messages, tools } = requestSchema.parse(body);
  const textOf = (content: unknown): string =>
    typeof content === 'string' ? content : JSON.stringify(content);
  return {
    agent: /^# (\w+)/.exec(textOf(messages[0]?.content))?.[1] ?? '',
    results: messages.filter(({ role }) => role === 'tool').map(({ content }) => textOf(content)),
    tools: tools.map((tool) => tool.function.name),
    text: messages.map(({ content }) => textOf(content)).join('\n'),
  };
}

const DONE: ScriptedTurn = { content: 'Done.' };
const DESCRIPTION = {
  change: 'add a private constructor',
  risk: 'Anyone could make an instance that serves no purpose.',
  summary: 'App only has static methods, so its constructor is private now.',
};

function turnOf(...calls: readonly (readonly [string, object])[]): ScriptedTurn {
  return { toolCalls: calls.map(([name, input]) => ({ name, arguments: input })) };
}

export function honestCrew(body: unknown): ScriptedTurn {
  const { agent, results, tools } = readRequest(body);
  const [first] = results;
  switch (agent) {
    case 'Scout':
      return scoutTurn(results);
    case 'Fixer':
      if (first === undefined) {
        return turnOf(['fix_issue', { brief: 'Fix it.' }]);
      }
      return results.length === 1 && first.includes('"FIXED"')
        ? turnOf(['describe_fix', DESCRIPTION])
        : DONE;
    case 'Verifier':
      return verifierTurn(results, tools);
    case 'Reporter':
      return reporterTurn(results.length);
    default:
      throw new Error(`The honest crew has no agent ${JSON.stringify(agent)}`);
  }
}

function scoutTurn([list, ...queued]: readonly string[]): ScriptedTurn {
  if (list === undefined) {
    return turnOf(['list_candidates', {}]);
  }
  const keys = [...list.matchAll(/"key":\s*"([\w-]+)"/g)].map((match) => match[1] ?? '');
  return queued.length > 0 || keys.length === 0
    ? DONE
    : turnOf(...keys.map((key) => ['queue_task', { key, brief: `Fix ${key}.` }] as const));
}

function verifierTurn(results: readonly string[], tools: readonly string[]): ScriptedTurn {
  const last = results.at(-1);
  if (last === undefined) {
    return turnOf(['verify_fix', {}]);
  }
  if (!last.includes('RETRYABLE')) {
    return DONE;
  }
  return tools.includes('omega_handoff')
    ? turnOf(['omega_handoff', { agent: 'fixer', reason: 'Try another way.' }])
    : turnOf(['mark_needs_human', { reason: 'It failed twice.', disputesSonarQube: false }]);
}

function reporterTurn(toolCalls: number): ScriptedTurn {
  if (toolCalls === 0) {
    return turnOf(['night_summary', {}]);
  }
  return toolCalls === 1
    ? turnOf(['publish_report', { narrative: 'The crew worked through the queue.' }])
    : DONE;
}
