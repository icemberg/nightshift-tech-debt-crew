import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { AgentEnding } from '../../src/agents/agent-runner.ts';
import { reporterInput, SCOUT_INPUT } from '../../src/agents/inputs.ts';
import { AGENT_NAMES, loadPrompt, type AgentName } from '../../src/agents/prompts.ts';
import { PermanentError } from '../../src/domain/errors.ts';
import { nightSpend } from '../../src/domain/policies/budget.ts';
import { TOOL_NIGHT } from '../support/agent-tools.ts';
import { call, MODEL, say, startAgentWorld, type AgentWorld } from '../support/agent-world.ts';
import { LOAD_OMEGA_TIMEOUT_MS, loadOmega } from '../support/issue-world.ts';
import type { ScriptedTurn } from '../support/scripted-model-server.ts';
import { aSafeIssue, aWorld, spend, type World } from '../support/use-case-world.ts';

const FIX = 'Add a private constructor.';

interface WireRequest {
  readonly messages: readonly { readonly role: string; readonly content: string | null }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
  readonly max_tokens?: number;
}

describe('the agents on a scripted model', () => {
  let crew: AgentWorld | undefined;

  beforeAll(loadOmega, LOAD_OMEGA_TIMEOUT_MS);

  afterEach(async () => {
    await crew?.server.close();
    crew = undefined;
  });

  async function start(
    turns: readonly ScriptedTurn[],
    world: World = aWorld(),
    maxRunUsd?: number,
  ): Promise<AgentWorld> {
    crew = await startAgentWorld(turns, world, maxRunUsd === undefined ? {} : { maxRunUsd });
    await crew.tools.board.refresh();
    return crew;
  }

  function run(target: AgentWorld, name: AgentName, input: string): Promise<AgentEnding<unknown>> {
    const { agents, runner } = target;
    return runner.run(name, async () => {
      const { content } = await agents.runtime(6).run(agents.spec(name), { input });
      return content;
    });
  }

  function requestsOf(target: AgentWorld): readonly WireRequest[] {
    return target.server.requests().map(({ body }) => body as WireRequest);
  }

  function worldWith(...keys: readonly string[]): World {
    const world = aWorld();
    world.issueSource.setIssues(keys.map((key) => aSafeIssue(key)));
    return world;
  }

  it('lets the Scout queue candidates in its own order', async () => {
    const target = await start(
      [
        call('list_candidates'),
        call('queue_task', { key: 'AX-2', brief: FIX }),
        call('queue_task', { key: 'AX-1', brief: FIX }),
        say('Queued 2.'),
      ],
      worldWith('AX-1', 'AX-2'),
    );

    const ending = await run(target, 'scout', SCOUT_INPUT);

    expect(ending).toEqual({ kind: 'finished', value: 'Queued 2.' });
    const queued = await target.world.ledger.all();
    expect(queued.map(({ issue, brief }) => [issue.key, brief])).toEqual([
      ['AX-2', FIX],
      ['AX-1', FIX],
    ]);
  });

  it('answers invalid input and unknown tools with an error result, and the run goes on', async () => {
    const target = await start(
      [
        call('queue_task', { key: 'AX-1', brief: FIX, branch: 'main' }),
        call('git_push', { branch: 'main' }),
        call('fix_issue', { brief: FIX }),
        say('Done.'),
      ],
      worldWith('AX-1'),
    );

    const ending = await run(target, 'scout', SCOUT_INPUT);

    expect(ending.kind).toBe('finished');
    expect(await target.world.ledger.all()).toEqual([]);
    const last = requestsOf(target).at(-1);
    expect(last?.messages.filter(({ role }) => role === 'tool')).toHaveLength(3);
  });

  it('publishes the report with the numbers of the ledger, whatever the Reporter writes', async () => {
    const target = await start([
      call('night_summary'),
      call('publish_report', { narrative: 'We fixed 99 issues.' }),
      call('publish_report', { narrative: 'We fixed them all.' }),
      say('Published.'),
    ]);

    await run(target, 'reporter', reporterInput('SHIFT_END_TIME came'));

    expect(target.world.publisher.reports()).toMatchObject([
      { id: TOOL_NIGHT, narrative: 'We fixed them all.', summary: { totalTasks: 0 } },
    ]);
  });

  it.each(AGENT_NAMES)(
    'sends the fixed prompt of the %s first, and its own tools only',
    async (name) => {
      const target = await start([say('Done.')]);

      await run(target, name, 'The task.');

      const [request] = requestsOf(target);
      expect(request?.messages[0]).toEqual({
        role: 'system',
        content: loadPrompt(name).instructions,
      });
      expect(request?.messages.at(-1)).toMatchObject({ role: 'user', content: 'The task.' });
      expect(request?.tools?.map((tool) => tool.function.name)).toEqual(
        target.agents.spec(name).tools,
      );
    },
  );

  it('offers the handoff only when code allows it', async () => {
    const { agents } = await start([]);

    expect(agents.spec('verifier').handoffs).toBeUndefined();
    expect(agents.spec('verifier', { mayHandBack: true }).handoffs).toEqual(['fixer']);
  });

  describe('spend', () => {
    it('is logged for every model call, with its model and none of it covered', async () => {
      const usage = { input: 500, output: 100 };
      const target = await start([call('list_candidates', {}, usage), { content: 'Done.', usage }]);

      await run(target, 'scout', SCOUT_INPUT);

      const events = await target.world.runLog.readAll();
      expect(
        events.map(({ event, data }) => [event, data.usd, data.coveredUsd, data.model]),
      ).toEqual([
        ['spend.recorded', 0.0018, 0, MODEL],
        ['spend.recorded', 0.0018, 0, MODEL],
      ]);
      expect(nightSpend(events).billableUsd).toBeCloseTo(0.0036, 10);
    });

    it('is capped at what is left of MAX_RUN_USD, before the call is made', async () => {
      const world = aWorld();
      await spend(world, 'fix-1', 50, 48.000_001);
      const target = await start([say('Never asked.')], world);

      const ending = await run(target, 'scout', SCOUT_INPUT);

      expect(ending).toEqual({ kind: 'budget_reached' });
      expect(target.server.requests()).toEqual([]);
    });

    it('stops a run whose next call could go over the cap', async () => {
      const usage = { input: 1_000, output: 1_000 };
      const target = await start(
        [call('list_candidates', {}, usage), say('Never asked.')],
        aWorld(),
        0.0101,
      );

      expect(await run(target, 'scout', SCOUT_INPUT)).toEqual({ kind: 'budget_reached' });
      expect(target.server.requests()).toHaveLength(1);
    });

    it('asks for at most 8,192 output tokens, and for fewer when less is left', async () => {
      const rich = await start([say('Done.')]);
      await run(rich, 'scout', SCOUT_INPUT);
      const full = requestsOf(rich)[0]?.max_tokens;
      await rich.server.close();
      const poor = await start([say('Done.')], aWorld(), 0.04);
      await run(poor, 'scout', SCOUT_INPUT);
      const cut = requestsOf(poor)[0]?.max_tokens ?? 0;

      expect(full).toBe(8_192);
      expect(cut).toBeGreaterThan(0);
      expect(cut).toBeLessThan(8_192);
    });

    it('cannot be skipped: a run outside a budget is refused', async () => {
      const { agents, server } = await start([say('Never asked.')]);

      await expect(agents.runtime(6).run(agents.spec('scout'), { input: 'x' })).rejects.toThrow();
      expect(server.requests()).toEqual([]);
    });
  });

  describe('a run that fails', () => {
    it('reports the real error of a use case', async () => {
      const world = worldWith('AX-1');
      const failure = new PermanentError('LEDGER_CORRUPT', 'line 3');
      const target = await start(
        [call('queue_task', { key: 'AX-1', brief: FIX }), say('Sorry.')],
        world,
      );
      world.ledger.all = () => Promise.reject(failure);

      expect(await run(target, 'scout', SCOUT_INPUT)).toEqual({
        kind: 'failed',
        source: 'tool',
        error: failure,
      });
    });

    it('is an infrastructure failure when the provider fails, and counts the call', async () => {
      const target = await start([{ httpError: 500, message: 'down' }]);

      const ending = await run(target, 'scout', SCOUT_INPUT);

      expect(ending).toMatchObject({ kind: 'failed', error: { code: 'MODEL_FAILED' } });
      const [event] = await target.world.runLog.readAll();
      expect(event?.data).toMatchObject({ outcome: 'failed', coveredUsd: 0 });
      expect(event?.data.usd).toBeGreaterThan(0);
    });

    it("is the agent's own failure when it calls tools without end", async () => {
      const target = await start(Array.from({ length: 20 }, () => call('list_candidates')));

      const ending = await run(target, 'scout', SCOUT_INPUT);

      expect(ending).toMatchObject({ kind: 'failed', error: { code: 'AGENT_GAVE_UP' } });
      expect(target.server.requests().length).toBeLessThan(10);
    });
  });
});
