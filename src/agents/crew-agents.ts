import {
  createScopedSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type AgentSpec,
  type ModelProvider,
  type ToolDefinition,
  type TraceSink,
} from '@future-agi/omega-core';

import type { AgentName, AgentPrompt } from './prompts.ts';

export interface CrewAgent {
  readonly prompt: AgentPrompt;
  /** The vendor:model id. */
  readonly model: string;
}

export interface CrewAgentsOptions {
  readonly agents: ReadonlyMap<AgentName, CrewAgent>;
  /** One provider per model in use. */
  readonly providers: readonly ModelProvider[];
  readonly tools: readonly ToolDefinition[];
  readonly trace: TraceSink;
}

interface Role {
  readonly id: AgentName;
  readonly name: string;
  /** The only tools the agent may call; Omega refuses any other name. */
  readonly tools: readonly string[];
}

const ROLES: readonly Role[] = [
  { id: 'scout', name: 'Scout', tools: ['list_candidates', 'queue_task'] },
  { id: 'fixer', name: 'Fixer', tools: ['fix_issue', 'describe_fix'] },
  { id: 'verifier', name: 'Verifier', tools: ['verify_fix', 'mark_needs_human'] },
  { id: 'reporter', name: 'Reporter', tools: ['night_summary', 'publish_report'] },
];

/**
 * The four agents as Omega runs them (ARCHITECTURE.md §8). The definitions hold only fixed text, so every
 * run of an agent starts with the same prompt.
 */
export class CrewAgents {
  readonly #options: CrewAgentsOptions;

  public constructor(options: CrewAgentsOptions) {
    this.#options = options;
  }

  /** The Verifier may hand back to the Fixer only when code says so; without that the tool is missing. */
  public spec(id: AgentName, options: { readonly mayHandBack?: boolean } = {}): AgentSpec {
    const role = ROLES.find((candidate) => candidate.id === id);
    const agent = this.#options.agents.get(id);
    if (role === undefined || agent === undefined) {
      throw new Error(`The ${id} is not configured`);
    }
    return {
      id,
      name: role.name,
      version: agent.prompt.version,
      instructions: agent.prompt.instructions,
      model: agent.model,
      tools: [...role.tools],
      skills: [],
      ...(options.mayHandBack === true ? { handoffs: ['fixer'] } : {}),
    };
  }

  /** An Omega runtime for these agents. After `maxTurns` turns with tool calls, a run must end. */
  public runtime(maxTurns: number): OmegaRuntime {
    const { providers, tools, trace } = this.#options;
    // Every call takes the budget of its run (RunBudget). Outside one, Omega would let it through, so the
    // fallback knows no price, and a call without a price is refused.
    const defaultLedger = createSpendBudgetLedger({ policy: { maxRunUsd: 1, priceTable: {} } });
    const providerRegistry = new ProviderRegistry();
    for (const provider of providers) {
      providerRegistry.register(
        createScopedSpendBudgetedModelProvider(provider, { defaultLedger }),
      );
    }
    const toolRegistry = new ToolRegistry({ validateInput: true });
    for (const tool of tools) {
      toolRegistry.register(tool);
    }
    return new OmegaRuntime({
      providers: providerRegistry,
      tools: toolRegistry,
      trace,
      autoTracing: false,
      // With Omega's journal, a run killed inside a tool cannot resume ("external effect is
      // indeterminate"). Without it the tool runs again, which is safe: every use case is idempotent.
      journal: false,
      streaming: 'off',
      // The provider retries refused calls already; a second layer would multiply the tries.
      modelRetry: false,
      maxTurns,
    });
  }
}
