import { chatCompletionsModel, InMemoryTraceSink, type JsonObject } from '@future-agi/omega-core';

import { AgentRunner } from '../../src/agents/agent-runner.ts';
import { CrewAgents } from '../../src/agents/crew-agents.ts';
import { AGENT_NAMES, loadPrompt } from '../../src/agents/prompts.ts';
import { RunBudget } from '../../src/agents/run-budget.ts';
import type { ModelFactory } from '../../src/agents/vendor-model.ts';
import { crewTools, type CrewTools } from './agent-tools.ts';
import {
  ScriptedModelServer,
  type ScriptedTurn,
  type ScriptedUsage,
} from './scripted-model-server.ts';
import { aWorld, type World } from './use-case-world.ts';

export const MODEL = 'openai:gpt-4.1';
export const PRICE = { inputPerMillionUsd: 2, outputPerMillionUsd: 8 };

export function call(
  name: string,
  input: JsonObject = {},
  usage: ScriptedUsage = { input: 0, output: 0 },
): ScriptedTurn {
  return { toolCalls: [{ name, arguments: input }], usage };
}

export const say = (content: string): ScriptedTurn => ({ content });

/** The real Omega client, pointed at the scripted model. */
export function scriptedModel(server: ScriptedModelServer): ModelFactory {
  return (model, apiKey) =>
    chatCompletionsModel({
      id: model,
      model: model.slice(model.indexOf(':') + 1),
      baseUrl: server.url,
      apiKey,
      retry: false,
    });
}

/** The real agents, prompts, tools and budget on the fakes of a world and a scripted model. */
export interface AgentWorld {
  readonly world: World;
  readonly server: ScriptedModelServer;
  readonly tools: CrewTools;
  readonly agents: CrewAgents;
  readonly runner: AgentRunner;
  readonly trace: InMemoryTraceSink;
}

export async function startAgentWorld(
  turns: readonly ScriptedTurn[],
  world: World = aWorld(),
  { maxRunUsd = 2, dryRun = false }: { maxRunUsd?: number; dryRun?: boolean } = {},
): Promise<AgentWorld> {
  const server = await ScriptedModelServer.start(turns);
  const tools = crewTools(world, { dryRun });
  const trace = new InMemoryTraceSink();
  const agents = new CrewAgents({
    agents: new Map(AGENT_NAMES.map((name) => [name, { prompt: loadPrompt(name), model: MODEL }])),
    providers: [scriptedModel(server)(MODEL, 'test-model-key')],
    tools: tools.tools,
    trace,
  });
  const budget = new RunBudget(world.runLog, { maxRunUsd, prices: { [MODEL]: PRICE } });
  return { world, server, tools, agents, runner: new AgentRunner(budget, tools.errors), trace };
}
