import { InMemoryTraceSink, type JsonObject } from '@future-agi/omega-core';

import { AgentRunner } from '../../src/agents/agent-runner.ts';
import { aicreditsFetch } from '../../src/agents/aicredits-fetch.ts';
import { CrewAgents } from '../../src/agents/crew-agents.ts';
import { ModelCalls } from '../../src/agents/model-calls.ts';
import { AGENT_NAMES, loadPrompt } from '../../src/agents/prompts.ts';
import { RunBudget } from '../../src/agents/run-budget.ts';
import { rateLimitWaiter } from '../../src/application/rate-limits.ts';
import { isAicreditsModel } from '../../src/config/models.ts';
import { crewTools, type CrewTools } from './agent-tools.ts';
import { NOW } from './domain.ts';
import {
  ScriptedModelServer,
  type ModelScript,
  type ScriptedTurn,
  type ScriptedUsage,
} from './scripted-model-server.ts';
import { scriptedModelAt } from './test-platform.ts';
import { aWorld, type World } from './use-case-world.ts';

export const MODEL = 'openai:gpt-4.1';
export const AICREDITS_MODEL = 'aicredits:anthropic/claude-haiku-5.5';
export const PRICE = { inputPerMillionUsd: 2, outputPerMillionUsd: 8 };

const NO_TOKENS: ScriptedUsage = { input: 0, output: 0 };

export function call(
  name: string,
  input: JsonObject = {},
  usage: ScriptedUsage = NO_TOKENS,
): ScriptedTurn {
  return { toolCalls: [{ name, arguments: input }], usage };
}

export const say = (content: string): ScriptedTurn => ({ content });

/** The real agents, prompts, tools and budget on the fakes of a world and a scripted model. */
export interface AgentWorld {
  readonly world: World;
  readonly server: ScriptedModelServer;
  readonly tools: CrewTools;
  readonly agents: CrewAgents;
  readonly runner: AgentRunner;
  readonly calls: ModelCalls;
  readonly trace: InMemoryTraceSink;
}

export interface AgentWorldOptions {
  readonly maxRunUsd?: number;
  readonly dryRun?: boolean;
  /** The model of every agent. */
  readonly model?: string;
  /** What stands under the fetch for aicredits; the real one unless a test plays the network. */
  readonly fetch?: typeof fetch;
}

export async function startAgentWorld(
  turns: ModelScript,
  world: World = aWorld(),
  options: AgentWorldOptions = {},
): Promise<AgentWorld> {
  const { maxRunUsd = 2, dryRun = false, model = MODEL } = options;
  const server = await ScriptedModelServer.start(turns);
  const tools = crewTools(world, { dryRun });
  const trace = new InMemoryTraceSink();
  const calls = new ModelCalls();
  const endsAt = new Date(NOW.getTime() + 8 * 3_600_000);
  const waitAsAsked = rateLimitWaiter({ ...world, endsAt, taskKey: () => calls.taskKey });
  const fetchModel = isAicreditsModel(model)
    ? aicreditsFetch({ ...world, model, calls, waitAsAsked, fetch: options.fetch })
    : undefined;
  const agents = new CrewAgents({
    agents: new Map(AGENT_NAMES.map((name) => [name, { prompt: loadPrompt(name), model }])),
    providers: [scriptedModelAt(server.url)(model, 'test-model-key', fetchModel)],
    tools: tools.tools,
    trace,
  });
  const budget = new RunBudget(world.runLog, calls, { maxRunUsd, prices: { [model]: PRICE } });
  const runner = new AgentRunner(budget, tools.errors);
  return { world, server, tools, agents, runner, calls, trace };
}
