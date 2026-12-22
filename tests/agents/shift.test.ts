import { describe, expect, it } from 'vitest';

import type { AgentEnding } from '../../src/agents/agent-runner.ts';
import { CandidateBoard } from '../../src/agents/candidate-board.ts';
import type { IssueEnding } from '../../src/agents/issue-runs.ts';
import type { ModelStop } from '../../src/agents/model-calls.ts';
import { Shift, type ShiftOptions } from '../../src/agents/shift.ts';
import { EscalateTask } from '../../src/application/use-cases/escalate-task.ts';
import type { ScoutIssuesOptions } from '../../src/application/use-cases/scout-issues.ts';
import {
  AgentGaveUpError,
  IssueRejectedError,
  PermanentError,
  TransientError,
} from '../../src/domain/errors.ts';
import { rejectionOf } from '../contract/suites/contract.ts';
import { drive, NOW } from '../support/domain.ts';
import {
  aSafeIssue,
  aWorld,
  listCandidates,
  publishReport,
  queueing,
  queueTask,
  scoutIssues,
  spend,
  startRound,
  type World,
} from '../support/use-case-world.ts';

const HOUR = 3_600_000;
const FINISHED: AgentEnding<unknown> = { kind: 'finished', value: undefined };

interface Script {
  /** What happens when an issue is worked on. By default the task goes to a human. */
  readonly work?: (key: string, mayStart: () => boolean) => Promise<IssueEnding>;
  readonly scout?: () => Promise<AgentEnding<unknown>>;
  readonly reporter?: (input: string) => Promise<AgentEnding<unknown>>;
  /** Why a model vendor takes no more calls, if it does not. */
  readonly modelStop?: () => ModelStop | undefined;
  readonly options?: Partial<ShiftOptions>;
  readonly caps?: Partial<ScoutIssuesOptions>;
}

/** The shift loop alone: the agents and the runs of an issue are plain functions here. */
function shiftOn(world: World, script: Script = {}) {
  const worked: string[] = [];
  const abandoned: string[] = [];
  const escalateTask = new EscalateTask(world, { maxUntrustedTextChars: 200 });
  const escalate = async (key: string): Promise<IssueEnding> => {
    // For no fault of the fix: these tests are not about rules that are left out.
    await escalateTask.execute({ key, reason: 'done here', cause: 'crew' });
    return 'DONE';
  };
  const shift = new Shift(
    {
      ...world,
      board: new CandidateBoard(() => listCandidates(world, script.caps).execute()),
      scout: script.scout ?? (() => Promise.resolve(FINISHED)),
      reporter: script.reporter ?? (() => Promise.resolve(FINISHED)),
      issueRuns: {
        work: (key, mayStart) => {
          worked.push(key);
          return (script.work ?? escalate)(key, mayStart);
        },
        abandon: (key) => {
          abandoned.push(key);
          return Promise.resolve();
        },
      },
      modelStop: script.modelStop ?? (() => undefined),
      scoutIssues: scoutIssues(world, script.caps),
      publishReport: publishReport(world),
      escalateTask,
    },
    {
      night: '2026-01-01',
      endsAt: new Date(NOW.getTime() + 8 * HOUR),
      scoutIntervalMinutes: 30,
      maxConsecutiveFailures: 3,
      maxRunUsd: 2,
      ...script.options,
    },
  );
  return { shift, worked, abandoned, escalate };
}

function worldWith(...keys: readonly string[]): World {
  const world = aWorld();
  world.issueSource.setIssues(keys.map((key) => aSafeIssue(key)));
  return world;
}

async function statuses(world: World): Promise<readonly string[]> {
  return (await world.ledger.all()).map(({ status }) => status);
}

describe('the shift loop', () => {
  it('scouts, works through the queue one by one and reports at SHIFT_END_TIME', async () => {
    const world = worldWith('AX-1', 'AX-2');
    const { shift, worked } = shiftOn(world);

    expect(await shift.run()).toBe('SHIFT_OVER');

    expect(worked).toEqual(['AX-1', 'AX-2']);
    expect(world.clock.now().getTime()).toBe(NOW.getTime() + 8 * HOUR);
    expect(world.publisher.reports()).toHaveLength(1);
    expect(world.runLog.names()[0]).toBe('shift.started');
    expect(world.runLog.names().at(-1)).toBe('shift.ended');
  });

  it('asks no model when there is nothing to choose, and looks again at each interval', async () => {
    const world = aWorld();
    let calls = 0;
    const scout = () => {
      calls += 1;
      return Promise.resolve(FINISHED);
    };

    await shiftOn(world, { scout }).shift.run();

    expect(calls).toBe(0);
    // Every 30 minutes for 8 hours, the first time at once.
    expect(world.issueSource.calls).toBe(16);
  });

  it('finds issues that appear during the night', async () => {
    const world = aWorld();
    const list = world.issueSource.listOpenIssues.bind(world.issueSource);
    world.issueSource.listOpenIssues = () => {
      if (world.clock.now().getTime() >= NOW.getTime() + HOUR) {
        world.issueSource.setIssues([aSafeIssue('AX-9')]);
      }
      return list();
    };

    const { shift, worked } = shiftOn(world);
    await shift.run();

    expect(worked).toEqual(['AX-9']);
  });

  describe('the rounds of the Scout', () => {
    const KEYS = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5', 'AX-6', 'AX-7'];
    const MINUTE = 60_000;
    const caps = { maxTasksPerScout: 3 };
    const stopped = new PermanentError('INTERRUPTED', 'stop');

    /** A Scout that asks for these keys, whatever code offered it or answers. */
    const scoutAskingFor = (world: World, keys: readonly string[]) => async () => {
      const candidates = KEYS.map((key) => aSafeIssue(key));
      for (const key of keys) {
        await queueing(world, caps).execute({ key, brief: 'Fix it.', candidates });
      }
      return FINISHED;
    };

    /** Each task and the minute of the night in which it was done. */
    async function timeline(world: World): Promise<readonly (readonly [string, number])[]> {
      return (await world.runLog.readAll())
        .filter(({ event }) => event === 'task.escalated')
        .map(({ taskKey, ts }) => [taskKey ?? '', (Date.parse(ts) - NOW.getTime()) / MINUTE]);
    }

    const SPREAD = [
      ...[
        ['AX-1', 0],
        ['AX-2', 0],
        ['AX-3', 0],
      ],
      ...[
        ['AX-4', 30],
        ['AX-5', 30],
        ['AX-6', 30],
      ],
      ['AX-7', 60],
    ];

    it('spread the work over the night when the Scout asks for everything at once', async () => {
      const world = worldWith(...KEYS);

      await shiftOn(world, { caps, scout: scoutAskingFor(world, KEYS) }).shift.run();

      expect(await timeline(world)).toEqual(SPREAD);
      expect(world.runLog.names()).not.toContain('scout.fallback');
    });

    it('spread it in the same way when code queues instead of the Scout', async () => {
      const world = worldWith(...KEYS);

      await shiftOn(world, { caps }).shift.run();

      expect(await timeline(world)).toEqual(SPREAD);
    });

    it('go on after a crash in the middle of one, with only the room it had left', async () => {
      const world = worldWith(...KEYS);
      const cutShort = async (): Promise<AgentEnding<unknown>> => {
        await scoutAskingFor(world, ['AX-1', 'AX-2'])();
        return { kind: 'failed', source: 'tool', error: stopped };
      };
      await rejectionOf(shiftOn(world, { caps, scout: cutShort }).shift.run());

      await shiftOn(world, { caps, scout: scoutAskingFor(world, KEYS) }).shift.run();

      expect(await timeline(world)).toEqual(SPREAD);
    });

    it('do not begin earlier because of a restart after a finished one', async () => {
      const world = worldWith(...KEYS);
      const crash = { caps, work: () => Promise.reject(stopped) };
      await rejectionOf(shiftOn(world, crash).shift.run());
      world.clock.advance(10 * MINUTE);

      await shiftOn(world, { caps }).shift.run();

      const minutes = (await timeline(world)).map(([, minute]) => minute);
      expect(minutes).toEqual([10, 10, 10, 30, 30, 30, 60]);
    });

    it('follow at once when the work of one took longer than the interval', async () => {
      const world = worldWith(...KEYS);
      const { shift, escalate } = shiftOn(world, {
        caps,
        work: (key) => {
          world.clock.advance(20 * MINUTE);
          return escalate(key);
        },
      });

      await shift.run();

      const minutes = (await timeline(world)).map(([, minute]) => minute);
      expect(minutes).toEqual([20, 40, 60, 80, 100, 120, 140]);
    });

    it('wait the whole interval after a resumed one that failed', async () => {
      const world = aWorld();
      await world.runLog.append({ level: 'info', event: 'shift.started', data: {} });
      await startRound(world);
      world.clock.advance(2 * HOUR);
      world.issueSource.listOpenIssues = () =>
        Promise.reject(new PermanentError('HTTP_AUTH', 'no'));

      expect(await shiftOn(world).shift.run()).toBe('CIRCUIT_OPEN');

      // Three failures, 30 minutes apart.
      expect(world.clock.now().getTime()).toBe(NOW.getTime() + 3 * HOUR);
    });
  });

  describe('when the Scout does not queue anything', () => {
    it.each<[string, AgentEnding<unknown>]>([
      ['it refuses', FINISHED],
      ['its model is down', { kind: 'failed', source: 'agent', error: new Error('503') }],
    ])(
      'because %s, code queues the candidates in the order of SonarQube',
      async (_what, ending) => {
        const world = worldWith('AX-2', 'AX-1');
        const { shift, worked } = shiftOn(world, { scout: () => Promise.resolve(ending) });

        await shift.run();

        expect(worked).toEqual(['AX-2', 'AX-1']);
        expect(world.runLog.names()).toContain('scout.fallback');
      },
    );

    it('works in the order of the Scout when it does', async () => {
      const world = worldWith('AX-1', 'AX-2');
      const scout = async () => {
        await queueTask(world, 'AX-2');
        await queueTask(world, 'AX-1');
        return FINISHED;
      };
      const { shift, worked } = shiftOn(world, { scout });

      await shift.run();

      expect(worked).toEqual(['AX-2', 'AX-1']);
      expect(world.runLog.names()).not.toContain('scout.fallback');
    });
  });

  describe('an error in one task', () => {
    it('sends that task to a human and the night goes on', async () => {
      const world = worldWith('AX-1', 'AX-2');
      const { shift, worked, escalate } = shiftOn(world, {
        work: (key) =>
          key === 'AX-1'
            ? Promise.reject(new PermanentError('GH_AUTH', 'no login'))
            : escalate(key),
      });

      expect(await shift.run()).toBe('SHIFT_OVER');

      expect(worked).toEqual(['AX-1', 'AX-2']);
      expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe(
        'The crew failed (GH_AUTH): no login',
      );
      expect(world.runLog.names()).toContain('task.failed');
    });

    it('that is a bug of the crew is isolated too', async () => {
      const world = worldWith('AX-1');
      const { shift } = shiftOn(world, { work: () => Promise.reject(new TypeError('x is null')) });

      await shift.run();

      expect((await world.ledger.get('AX-1'))?.lastFeedback).toContain('UNEXPECTED_ERROR');
    });

    it('never takes a task twice, even when its status did not change', async () => {
      const world = worldWith('AX-1');
      const { shift, worked } = shiftOn(world, { work: () => Promise.resolve('SHIFT_OVER') });

      expect(await shift.run()).toBe('SHIFT_OVER');
      expect(worked).toEqual(['AX-1']);
    });
  });

  describe('the circuit breaker', () => {
    const KEYS = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5'];

    it('stops new work after MAX_CONSECUTIVE_FAILURES and reports at once', async () => {
      const world = worldWith(...KEYS);
      const down = new PermanentError('GH_AUTH', 'no login');
      const { shift, worked } = shiftOn(world, { work: () => Promise.reject(down) });

      expect(await shift.run()).toBe('CIRCUIT_OPEN');

      expect(worked).toHaveLength(3);
      expect(await statuses(world)).toEqual([
        ...['NEEDS_HUMAN', 'NEEDS_HUMAN', 'NEEDS_HUMAN'],
        ...['QUEUED', 'QUEUED'],
      ]);
      expect(world.clock.now()).toEqual(NOW);
      expect(world.publisher.reports()).toHaveLength(1);
    });

    it('counts only failures in a row', async () => {
      const world = worldWith(...KEYS);
      const down = new PermanentError('GH_AUTH', 'no login');
      const { shift, worked, escalate } = shiftOn(world, {
        work: (key) => (key === 'AX-3' ? escalate(key) : Promise.reject(down)),
      });

      expect(await shift.run()).toBe('SHIFT_OVER');
      expect(worked).toEqual(KEYS);
    });

    it.each<[string, Error]>([
      ['a rule of the crew', new IssueRejectedError('not allowed')],
      ['an agent that gave up', new AgentGaveUpError('fixer', undefined)],
    ])('does not count %s', async (_what, error) => {
      const world = worldWith(...KEYS);
      const { shift, worked } = shiftOn(world, { work: () => Promise.reject(error) });

      expect(await shift.run()).toBe('SHIFT_OVER');
      expect(worked).toEqual(KEYS);
    });

    it('opens when SonarQube stays down', async () => {
      const world = aWorld();
      const down = new PermanentError('HTTP_AUTH', 'token refused');
      world.issueSource.listOpenIssues = () => Promise.reject(down);

      expect(await shiftOn(world).shift.run()).toBe('CIRCUIT_OPEN');
      expect(world.runLog.names().filter((name) => name === 'scout.failed')).toHaveLength(3);
    });
  });

  describe('what stops the whole shift', () => {
    it.each(['INTERRUPTED', 'LEDGER_WRITE_FAILED', 'RUN_LOG_CORRUPT', 'MODEL_KEY_REFUSED'])(
      '%s is thrown on, and the task keeps its status',
      async (code) => {
        const world = worldWith('AX-1');
        const failure = new PermanentError(code, 'stop');
        const { shift } = shiftOn(world, { work: () => Promise.reject(failure) });

        expect(await rejectionOf(shift.run())).toBe(failure);
        expect(await statuses(world)).toEqual(['QUEUED']);
        expect(world.runLog.names()).not.toContain('shift.ended');
      },
    );
  });

  it('is stopped by a refused model key in the Scout too, with nothing queued', async () => {
    const world = worldWith('AX-1');
    const error = new PermanentError('MODEL_KEY_REFUSED', 'bad key');
    const { shift } = shiftOn(world, {
      scout: () => Promise.resolve({ kind: 'failed', source: 'agent', error }),
    });

    expect(await rejectionOf(shift.run())).toBe(error);
    expect(await world.ledger.all()).toEqual([]);
    expect(world.publisher.reports()).toEqual([]);
  });

  describe.each<[ModelStop, string]>([
    ['QUOTA_REACHED', 'the aicredits wallet is empty, or the budget of its key is used up'],
    ['RATE_LIMITED', 'a service asked to wait past SHIFT_END_TIME'],
  ])('when the model vendor stops it with %s', (stop, why) => {
    it('takes no new task, leaves the parked one as it is and reports at once', async () => {
      const world = worldWith('AX-1', 'AX-2');
      let stopped: ModelStop | undefined;
      const { shift, worked } = shiftOn(world, {
        work: () => {
          stopped = stop;
          return Promise.resolve('PARKED');
        },
        modelStop: () => stopped,
      });

      expect(await shift.run()).toBe(stop);

      expect(worked).toEqual(['AX-1']);
      expect(await statuses(world)).toEqual(['QUEUED', 'QUEUED']);
      expect(world.clock.now()).toEqual(NOW);
      expect(world.publisher.reports()[0]?.narrative).toContain(why);
      expect(world.runLog.names().at(-1)).toBe('shift.ended');
    });

    it('queues nothing for a Scout that could not choose', async () => {
      const world = worldWith('AX-1');
      let stopped: ModelStop | undefined;
      const { shift, worked } = shiftOn(world, {
        scout: () => {
          stopped = stop;
          return Promise.resolve({ kind: 'blocked' });
        },
        modelStop: () => stopped,
      });

      expect(await shift.run()).toBe(stop);

      expect(worked).toEqual([]);
      expect(await world.ledger.all()).toEqual([]);
      expect(world.runLog.names()).not.toContain('scout.fallback');
    });
  });

  it('stops when the budget is reached, with the queue as it is', async () => {
    const world = worldWith('AX-1', 'AX-2');
    const { shift, worked, escalate } = shiftOn(world, {
      work: async (key) => {
        await spend(world, key, 2);
        return escalate(key);
      },
    });

    expect(await shift.run()).toBe('BUDGET_REACHED');
    expect(worked).toEqual(['AX-1']);
    expect(await statuses(world)).toEqual(['NEEDS_HUMAN', 'QUEUED']);
  });

  it('goes on when a subscription covers the whole spend', async () => {
    const world = worldWith('AX-1', 'AX-2');
    const { shift, worked, escalate } = shiftOn(world, {
      work: async (key) => {
        await spend(world, key, 50, 50);
        return escalate(key);
      },
    });

    expect(await shift.run()).toBe('SHIFT_OVER');
    expect(worked).toHaveLength(2);
  });

  it('takes no new task after SHIFT_END_TIME, and tells the running one', async () => {
    const world = worldWith('AX-1', 'AX-2');
    const allowed: boolean[] = [];
    const { shift, worked, escalate } = shiftOn(world, {
      work: (key, mayStart) => {
        allowed.push(mayStart());
        world.clock.advance(9 * HOUR);
        allowed.push(mayStart());
        return escalate(key);
      },
    });

    expect(await shift.run()).toBe('SHIFT_OVER');
    expect(worked).toEqual(['AX-1']);
    expect(allowed).toEqual([true, false]);
  });

  describe('after a crash', () => {
    async function interrupted(): Promise<World> {
      const world = aWorld();
      await world.runLog.append({ level: 'info', event: 'shift.started', data: {} });
      await queueTask(world, 'AX-1');
      await world.ledger.save(drive(await queueTask(world, 'AX-2'), ['start_fix']));
      world.clock.advance(1_000);
      return world;
    }

    it('logs shift.resumed with the gap and takes the task in progress first', async () => {
      const world = await interrupted();
      const { shift, worked } = shiftOn(world);

      await shift.run();

      expect(worked).toEqual(['AX-2', 'AX-1']);
      const resumed = (await world.runLog.readAll()).find(({ event }) => event === 'shift.resumed');
      expect(resumed?.data).toEqual({ gapMs: 1_000 });
      expect(world.publisher.reports()[0]?.summary.recoveredCrashes).toBe(1);
    });

    it('finishes the task in progress after SHIFT_END_TIME too, and no other', async () => {
      const world = await interrupted();
      const { shift, worked } = shiftOn(world, { options: { endsAt: NOW } });

      expect(await shift.run()).toBe('SHIFT_OVER');
      expect(worked).toEqual(['AX-2']);
    });
  });

  describe('a crash that comes back', () => {
    /** The process dies while it works: nothing is caught, and nothing more is logged. */
    const dies = () => Promise.reject(new PermanentError('INTERRUPTED', 'killed'));

    it('hands a task to a human after two resumes, and goes on with the next one', async () => {
      const world = worldWith('AX-1', 'AX-2');
      const work = (key: string) => (key === 'AX-1' ? dies() : Promise.resolve('DONE' as const));
      for (let start = 1; start <= 3; start += 1) {
        await rejectionOf(shiftOn(world, { work }).shift.run());
      }
      const last = shiftOn(world, { work });

      await last.shift.run();

      expect(last.abandoned).toEqual(['AX-1']);
      expect(last.worked).toEqual(['AX-2']);
      const task = await world.ledger.get('AX-1');
      expect(task?.status).toBe('NEEDS_HUMAN');
      expect(task?.lastFeedback).toContain('broke off 3 times while it worked on this issue');
    });

    it('does not count a stop that a person asked for', async () => {
      const world = worldWith('AX-1');
      for (let start = 1; start <= 4; start += 1) {
        await rejectionOf(shiftOn(world, { work: dies }).shift.run());
        await world.runLog.append({ level: 'info', event: 'shift.stopped', data: {} });
      }
      const last = shiftOn(world);

      await last.shift.run();

      expect(last.worked).toEqual(['AX-1']);
    });

    it('asks the Scout no more after two resumes of one round: code queues the issues', async () => {
      const world = worldWith('AX-1');
      let asked = 0;
      const scout = (): Promise<AgentEnding<unknown>> => {
        asked += 1;
        const error = new PermanentError('INTERRUPTED', 'killed');
        return Promise.resolve({ kind: 'failed', source: 'tool', error });
      };
      for (let start = 1; start <= 3; start += 1) {
        await rejectionOf(shiftOn(world, { scout }).shift.run());
      }
      const last = shiftOn(world, { scout, options: { endsAt: new Date(NOW.getTime() + 1) } });

      await last.shift.run();

      expect(asked).toBe(3);
      expect(last.worked).toEqual(['AX-1']);
      const events = await world.runLog.readAll();
      expect(events.find(({ event }) => event === 'scout.fallback')?.data).toMatchObject({
        ending: 'cut_short',
      });
    });
  });

  it.each([
    ['outage', new TransientError('HTTP_503', 'down')],
    ['outage', new PermanentError('MODEL_FAILED', 'the provider is down')],
    ['crew', new PermanentError('GH_AUTH', 'no login')],
    ['crew', new TypeError('a bug')],
  ])('hands a task over for the cause %s after %s', async (cause, error) => {
    const world = worldWith('AX-1');

    await shiftOn(world, { work: () => Promise.reject(error) }).shift.run();

    expect((await world.ledger.get('AX-1'))?.handOverCause).toBe(cause);
    expect((await world.handedOver.all()).size).toBe(0);
  });

  it('takes no more issues of a rule after two failed fixes in a row, and goes on with others', async () => {
    const world = worldWith('AX-1', 'AX-2', 'AX-3');
    const other = aSafeIssue('AX-4', { rule: 'java:S1481' });
    world.issueSource.setIssues([...['AX-1', 'AX-2', 'AX-3'].map((key) => aSafeIssue(key)), other]);
    const work = async (key: string): Promise<IssueEnding> => {
      await new EscalateTask(world, { maxUntrustedTextChars: 200 }).execute({ key, reason: 'No.' });
      return 'DONE';
    };
    const { shift, worked } = shiftOn(world, { work, caps: { maxTasksPerScout: 2 } });

    await shift.run();

    expect(worked).toEqual(['AX-1', 'AX-2', 'AX-4']);
    expect(world.publisher.reports()[0]?.summary.leftOutRules).toEqual([
      { rule: 'java:S1118', keys: ['AX-1', 'AX-2'] },
    ]);
  });

  it('goes on after a stop without counting a crash, after SHIFT_END_TIME too', async () => {
    const world = aWorld();
    await world.ledger.save(drive(await queueTask(world, 'AX-1'), ['start_fix']));
    for (const event of ['shift.started', 'shift.stopped']) {
      await world.runLog.append({ level: 'info', event, data: {} });
    }
    const { shift, worked } = shiftOn(world, { options: { endsAt: NOW } });

    expect(await shift.run()).toBe('SHIFT_OVER');

    expect(worked).toEqual(['AX-1']);
    expect(world.runLog.names()).not.toContain('shift.resumed');
    expect(world.publisher.reports()[0]?.summary.recoveredCrashes).toBe(0);
  });

  it('does nothing when it begins after its end, so it changes no finished report', async () => {
    const world = worldWith('AX-1');
    const { shift, worked } = shiftOn(world, { options: { endsAt: NOW } });

    expect(await shift.run()).toBe('TOO_LATE');
    expect(worked).toEqual([]);
    expect(world.runLog.names()).toEqual([]);
    expect(world.publisher.reports()).toEqual([]);
  });

  it('can run twice in one night without working on a task again', async () => {
    const world = worldWith('AX-1');
    const options = { maxRunUsd: 2 };
    await shiftOn(world, { options }).shift.run();
    const again = shiftOn(world, { options: { endsAt: new Date(NOW.getTime() + 9 * HOUR) } });

    await again.shift.run();

    expect(again.worked).toEqual([]);
    expect(world.runLog.names().filter((name) => name === 'shift.started')).toHaveLength(2);
  });

  describe('the report', () => {
    it('is the one of the Reporter when it publishes', async () => {
      const world = aWorld();
      const inputs: string[] = [];
      const reporter = async (input: string) => {
        inputs.push(input);
        await publishReport(world).execute({ shiftDate: '2026-01-01', narrative: 'A calm night.' });
        return FINISHED;
      };

      await shiftOn(world, { reporter }).shift.run();

      expect(world.publisher.reports().map(({ narrative }) => narrative)).toEqual([
        'A calm night.',
      ]);
      expect(inputs).toEqual([
        'The shift is over, because SHIFT_END_TIME came. Write and publish the morning report.',
      ]);
    });

    it.each<[string, AgentEnding<unknown>]>([
      ['says nothing useful', FINISHED],
      ['has no budget left', { kind: 'budget_reached' }],
      ['has no money left at its vendor', { kind: 'blocked' }],
      ['fails', { kind: 'failed', source: 'agent', error: new Error('503') }],
    ])('is written by code when the Reporter %s', async (_what, ending) => {
      const world = aWorld();

      await shiftOn(world, { reporter: () => Promise.resolve(ending) }).shift.run();

      const [report] = world.publisher.reports();
      expect(report?.narrative).toContain('The shift ended because SHIFT_END_TIME came.');
      expect(world.runLog.names()).toContain('report.fallback');
    });
  });
});
