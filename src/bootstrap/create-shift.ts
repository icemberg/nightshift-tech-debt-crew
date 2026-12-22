import { join } from 'node:path';

import type { JsonObject, ModelProvider, ToolDefinition, TraceSink } from '@future-agi/omega-core';

import { AgentRunner, type AgentCall } from '../agents/agent-runner.ts';
import { aicreditsFetch } from '../agents/aicredits-fetch.ts';
import { CandidateBoard } from '../agents/candidate-board.ts';
import { CrewAgents } from '../agents/crew-agents.ts';
import { DurableRuns } from '../agents/durable-runs.ts';
import { IssueRuns } from '../agents/issue-runs.ts';
import { ModelCalls } from '../agents/model-calls.ts';
import type { AgentName } from '../agents/prompts.ts';
import { RunBudget, type RunBudgetOptions } from '../agents/run-budget.ts';
import { openRunStore } from '../agents/run-store.ts';
import { Shift, type ShiftOptions } from '../agents/shift.ts';
import { describeFixTool } from '../agents/tools/describe-fix.ts';
import { fixIssueTool } from '../agents/tools/fix-issue.ts';
import { listCandidatesTool } from '../agents/tools/list-candidates.ts';
import { markNeedsHumanTool } from '../agents/tools/mark-needs-human.ts';
import { nightSummaryTool } from '../agents/tools/night-summary.ts';
import { publishReportTool } from '../agents/tools/publish-report.ts';
import { queueTaskTool } from '../agents/tools/queue-task.ts';
import { ToolErrors } from '../agents/tools/tool-errors.ts';
import { verifyFixTool } from '../agents/tools/verify-fix.ts';
import { nightTrace } from '../agents/trace.ts';
import { rateLimitWaiter } from '../application/rate-limits.ts';
import { apiKeyVariableOf, isAicreditsModel } from '../config/models.ts';
import type { Config } from '../config/schema.ts';
import type { FixerRuns } from '../domain/ports/shift-lock.ts';
import { toLogValue } from '../infrastructure/logging/log-value.ts';
import { createServiceHealth } from './container.ts';
import { createCrew, type Crew } from './create-crew.ts';
import { createRedactor, crewAgents } from './options.ts';
import type { Platform } from './platform.ts';
import { serviceProbes } from './setup-checks.ts';

/** Turns with tool calls a run may take: enough for each tool and a correction, too few to loop. */
const MAX_TURNS = 6;

export interface NightOptions {
  /** The name of the night's folders, and the id of its report. */
  readonly night: string;
  readonly endsAt: Date;
  readonly dryRun: boolean;
  readonly fixerRuns: FixerRuns;
}

export interface OpenShift {
  readonly shift: Shift;
  readonly crew: Crew;
  /** Releases the run store. */
  close(): void;
}

/** Wires the agents, their tools and their runs around the use cases of one night. */
export async function openShift(
  config: Config,
  platform: Platform,
  options: NightOptions,
): Promise<OpenShift> {
  const { clock, recoverStaleAfterMs } = platform;
  const crew = createCrew(config, platform, options.night, options);
  const { agents, runner, board, trace, calls } = createAgents(config, platform, crew, options);
  const store = await openRunStore(join(config.STATE_DIR, options.night, 'runs.sqlite'));
  const runtime = agents.runtime(MAX_TURNS);
  const runs = new DurableRuns({ runtime, store, trace, clock, recoverStaleAfterMs });
  const issueRuns = new IssueRuns(
    { ...crew, agents, runner, runs },
    { maxRunUsd: config.MAX_RUN_USD, maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS },
  );
  const call = (name: AgentName, maxTurns: number): AgentCall => {
    const runtime = agents.runtime(maxTurns);
    return (input) => runner.run(name, () => runtime.run(agents.spec(name), { input }));
  };
  // The Scout may queue its candidates one per turn.
  const scout = call('scout', config.MAX_TASKS_PER_SCOUT + MAX_TURNS);
  const reporter = call('reporter', MAX_TURNS);
  const modelStop = () => calls.stop;
  const health = createServiceHealth(serviceProbes(config, platform));
  const outside = { clock, health, random: Math.random };
  const parts = { ...crew, ...outside, board, issueRuns, scout, reporter, modelStop };
  const close = (): void => {
    store.close();
  };
  return { shift: new Shift(parts, shiftOptions(config, options)), crew, close };
}

interface AgentParts {
  readonly agents: CrewAgents;
  readonly runner: AgentRunner;
  readonly board: CandidateBoard;
  readonly trace: TraceSink;
  readonly calls: ModelCalls;
}

function createAgents(
  config: Config,
  platform: Platform,
  crew: Crew,
  { night, endsAt }: NightOptions,
): AgentParts {
  const { runLog, listCandidates } = crew;
  const calls = new ModelCalls();
  const errors = new ToolErrors();
  const { clock } = platform;
  const taskKey = (): string | undefined => calls.taskKey;
  const waitAsAsked = rateLimitWaiter({ clock, runLog, endsAt, taskKey });
  const board = new CandidateBoard(() => listCandidates.execute());
  const redactor = createRedactor(config);
  const trace = nightTrace(
    join(config.RUNS_DIR, night, 'omega-trace.json'),
    (data) => toLogValue(data, redactor) as JsonObject,
  );
  const agents = new CrewAgents({
    agents: crewAgents(config),
    providers: createProviders(config, platform, (model) =>
      isAicreditsModel(model) ? aicreditsFetch({ runLog, model, calls, waitAsAsked }) : undefined,
    ),
    tools: createTools(config, crew, { board, errors, night }),
    trace,
  });
  const runner = new AgentRunner(new RunBudget(runLog, calls, budgetOptions(config)), errors);
  return { agents, runner, board, trace, calls };
}

function createTools(
  config: Config,
  crew: Crew,
  { board, errors, night }: { board: CandidateBoard; errors: ToolErrors; night: string },
): readonly ToolDefinition[] {
  const maxChars = config.MAX_UNTRUSTED_TEXT_CHARS;
  return [
    listCandidatesTool(board, errors, maxChars),
    queueTaskTool(crew.queueTask, board, errors),
    fixIssueTool(crew.fixIssue, errors, maxChars),
    describeFixTool(crew.describeFix, errors),
    verifyFixTool(crew.verifyFix, errors, maxChars),
    markNeedsHumanTool(crew.escalateTask, errors),
    nightSummaryTool(crew.buildNightSummary, errors, maxChars),
    publishReportTool(crew.publishReport, errors, night),
  ];
}

/** One provider per model in use, each with the key of its vendor. loadConfig has checked the keys. */
function createProviders(
  config: Config,
  platform: Platform,
  fetchFor: (model: string) => typeof fetch | undefined,
): readonly ModelProvider[] {
  const settings = new Map<string, unknown>(Object.entries(config));
  const models = new Set([...crewAgents(config).values()].map(({ model }) => model));
  return [...models].map((model) => {
    const apiKey = String(settings.get(apiKeyVariableOf(model) ?? ''));
    return platform.createModel(model, apiKey, fetchFor(model));
  });
}

function budgetOptions({ MAX_RUN_USD, MODEL_PRICES }: Config): RunBudgetOptions {
  const prices = Object.fromEntries(MODEL_PRICES.map(({ model, ...price }) => [model, price]));
  return { maxRunUsd: MAX_RUN_USD, prices };
}

function shiftOptions(config: Config, { night, endsAt }: NightOptions): ShiftOptions {
  return {
    night,
    endsAt,
    scoutIntervalMinutes: config.SCOUT_INTERVAL_MINUTES,
    maxConsecutiveFailures: config.MAX_CONSECUTIVE_FAILURES,
    maxRunUsd: config.MAX_RUN_USD,
  };
}
