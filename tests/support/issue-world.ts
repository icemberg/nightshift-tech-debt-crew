import { join } from 'node:path';

import type { SqliteDurableRunStore } from '@future-agi/omega-core';

import { DurableRuns } from '../../src/agents/durable-runs.ts';
import { IssueRuns } from '../../src/agents/issue-runs.ts';
import { openRunStore } from '../../src/agents/run-store.ts';
import { EscalateTask } from '../../src/application/use-cases/escalate-task.ts';
import { TOOL_TEXT_CHARS } from './agent-tools.ts';
import { startAgentWorld, type AgentWorld, type AgentWorldOptions } from './agent-world.ts';
import { makeTempDir, removeTree } from './harness-fs.ts';
import type { ScriptedTurn } from './scripted-model-server.ts';
import { aWorld, queueTask, verifyFix, type World } from './use-case-world.ts';

export interface IssueWorldOptions extends AgentWorldOptions {
  readonly world?: World;
  /** A run silent for this long is taken over; real time, since Omega has its own clock. */
  readonly recoverStaleAfterMs?: number;
}

/** The runs of one issue on a real SQLite store, a scripted model and the fakes of a world. */
export interface IssueWorld extends AgentWorld {
  readonly store: SqliteDurableRunStore;
  readonly runs: DurableRuns;
  readonly issueRuns: IssueRuns;
  close(): Promise<void>;
}

/** The time `loadOmega` may take on a busy machine. */
export const LOAD_OMEGA_TIMEOUT_MS = 60_000;

/**
 * Runs one agent once. Omega loads much of itself only then, which can take longer than a test may, so a
 * suite does it first, in `beforeAll` with a limit of its own.
 */
export async function loadOmega(): Promise<void> {
  const crew = await startIssueWorld([{ content: 'Hello.' }]);
  await queueTask(crew.world);
  await crew.issueRuns.work('AX-1', () => true);
  await crew.close();
}

export async function startIssueWorld(
  turns: readonly ScriptedTurn[],
  options: IssueWorldOptions = {},
): Promise<IssueWorld> {
  const { world = aWorld(), recoverStaleAfterMs, ...agentOptions } = options;
  const { maxRunUsd = 2, dryRun = false } = agentOptions;
  const crew = await startAgentWorld(turns, world, agentOptions);
  const folder = makeTempDir('runs');
  const store = await openRunStore(join(folder, 'night', 'runs.sqlite'));
  const runs = new DurableRuns({
    runtime: crew.agents.runtime(6),
    store,
    trace: crew.trace,
    clock: world.clock,
    recoverStaleAfterMs,
  });
  const parts = {
    ledger: world.ledger,
    runLog: world.runLog,
    agents: crew.agents,
    runner: crew.runner,
    runs,
    verifyFix: verifyFix(world, { dryRun }),
    escalateTask: new EscalateTask(world, { maxUntrustedTextChars: TOOL_TEXT_CHARS }),
  };
  const issueRuns = new IssueRuns(parts, { maxRunUsd, maxUntrustedTextChars: TOOL_TEXT_CHARS });
  return {
    ...crew,
    store,
    runs,
    issueRuns,
    close: async () => {
      store.close();
      await crew.server.close();
      removeTree(folder);
    },
  };
}
