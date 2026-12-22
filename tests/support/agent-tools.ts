import {
  ToolRegistry,
  type JsonObject,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolResult,
} from '@future-agi/omega-core';

import { DescribeFix } from '../../src/application/use-cases/describe-fix.ts';
import { EscalateTask } from '../../src/application/use-cases/escalate-task.ts';
import { QueueTask } from '../../src/application/use-cases/queue-task.ts';
import { CandidateBoard } from '../../src/agents/candidate-board.ts';
import { describeFixTool } from '../../src/agents/tools/describe-fix.ts';
import { fixIssueTool } from '../../src/agents/tools/fix-issue.ts';
import { listCandidatesTool } from '../../src/agents/tools/list-candidates.ts';
import { markNeedsHumanTool } from '../../src/agents/tools/mark-needs-human.ts';
import { nightSummaryTool } from '../../src/agents/tools/night-summary.ts';
import { publishReportTool } from '../../src/agents/tools/publish-report.ts';
import { queueTaskTool } from '../../src/agents/tools/queue-task.ts';
import { ToolErrors } from '../../src/agents/tools/tool-errors.ts';
import { verifyFixTool } from '../../src/agents/tools/verify-fix.ts';
import {
  buildNightSummary,
  fixIssue,
  listCandidates,
  publishReport,
  SCOUT_DEFAULTS,
  verifyFix,
  type World,
} from './use-case-world.ts';

export const TOOL_TEXT_CHARS = 200;
export const TOOL_NIGHT = '2026-01-01';

const FIRST_ATTEMPT: JsonObject = { taskKey: 'AX-1', attempt: 1 };

export interface CrewTools {
  readonly tools: readonly ToolDefinition[];
  readonly board: CandidateBoard;
  readonly errors: ToolErrors;
  /** Runs a tool as Omega does: the input is validated first, and an error becomes a failed result. */
  run(name: string, input?: JsonObject, metadata?: JsonObject): Promise<ToolResult>;
}

/** Every tool of the crew on the fakes of a world. */
export function crewTools(world: World, { dryRun = false } = {}): CrewTools {
  const errors = new ToolErrors();
  const board = new CandidateBoard(() => listCandidates(world).execute());
  const options = { ...SCOUT_DEFAULTS, maxUntrustedTextChars: TOOL_TEXT_CHARS };
  const tools = [
    listCandidatesTool(board, errors, TOOL_TEXT_CHARS),
    queueTaskTool(new QueueTask(world, options), board, errors),
    fixIssueTool(fixIssue(world), errors, TOOL_TEXT_CHARS),
    describeFixTool(new DescribeFix(world), errors),
    verifyFixTool(verifyFix(world, { dryRun }), errors, TOOL_TEXT_CHARS),
    markNeedsHumanTool(new EscalateTask(world, options), errors),
    nightSummaryTool(buildNightSummary(world), errors, TOOL_TEXT_CHARS),
    publishReportTool(publishReport(world), errors, TOOL_NIGHT),
  ];
  const registry = new ToolRegistry({ validateInput: true });
  for (const tool of tools) {
    registry.register(tool);
  }
  return {
    tools,
    board,
    errors,
    run: (name, input = {}, metadata = FIRST_ATTEMPT) =>
      registry.execute(name, input, { metadata } as unknown as ToolExecutionContext),
  };
}
