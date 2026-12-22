import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { CandidateBoard } from '../../src/agents/candidate-board.ts';
import { Shift } from '../../src/agents/shift.ts';
import { EscalateTask } from '../../src/application/use-cases/escalate-task.ts';
import { PermanentError, TransientError } from '../../src/domain/errors.ts';
import { COST_CAP_REACHED_EVENT } from '../../src/domain/policies/budget.ts';
import { gateResultForCommit } from '../../src/domain/policies/gate-result.ts';
import type { RunEvent } from '../../src/domain/ports/run-log.ts';
import { NOW } from '../support/domain.ts';
import { honestCrew } from '../support/honest-crew.ts';
import {
  LOAD_OMEGA_TIMEOUT_MS,
  loadOmega,
  startIssueWorld,
  type IssueWorld,
} from '../support/issue-world.ts';
import {
  APP,
  APP_FIXED,
  aSafeIssue,
  analysis,
  aWorld,
  listCandidates,
  publishReport,
  scoutIssues,
  type World,
} from '../support/use-case-world.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GOOD_FIX = { edits: { [APP]: APP_FIXED } };
const FINISHED = { kind: 'finished', value: undefined } as const;
const NETWORK = () => new TransientError('HTTP_NETWORK', 'the request failed (ENOTFOUND)');

describe('a shift during an outage', () => {
  let crew: IssueWorld | undefined;

  beforeAll(loadOmega, LOAD_OMEGA_TIMEOUT_MS);

  afterEach(async () => {
    await crew?.close();
    crew = undefined;
  });

  /** One issue, a fix that passes, a gate that passes. The real runs of the issue on a scripted model. */
  function aNightWith(...keys: readonly string[]): World {
    const world = aWorld();
    world.issueSource.setIssues(keys.map((key) => aSafeIssue(key)));
    world.fixer.willRun(GOOD_FIX, GOOD_FIX);
    world.gate.status = ({ sha }) => Promise.resolve(gateResultForCommit(sha, analysis(sha)));
    return world;
  }

  async function shiftOn(world: World, endsAt = new Date(NOW.getTime() + 8 * HOUR)) {
    crew = await startIssueWorld(honestCrew, { world });
    return new Shift(
      {
        ...world,
        board: new CandidateBoard(() => listCandidates(world).execute()),
        scout: () => Promise.resolve(FINISHED),
        reporter: () => Promise.resolve(FINISHED),
        issueRuns: crew.issueRuns,
        modelStop: () => undefined,
        scoutIssues: scoutIssues(world),
        publishReport: publishReport(world),
        escalateTask: new EscalateTask(world, { maxUntrustedTextChars: 200 }),
      },
      {
        night: '2026-01-01',
        endsAt,
        scoutIntervalMinutes: 30,
        // One counted failure would end the night.
        maxConsecutiveFailures: 1,
        maxRunUsd: 2,
      },
    );
  }

  async function eventsOf(world: World, ...names: string[]): Promise<readonly RunEvent[]> {
    return (await world.runLog.readAll()).filter(({ event }) => names.includes(event));
  }

  /** Takes the network down for a while at the first call of this method, which then fails while it is down. */
  function breakAt<T extends object>(world: World, port: T, method: keyof T, ms: number): void {
    const work = Reflect.get(port, method) as (...args: unknown[]) => Promise<unknown>;
    let isNew = true;
    const broken = (...args: unknown[]): Promise<unknown> => {
      if (isNew) {
        isNew = false;
        world.health.breakFor(ms, 'internet');
      }
      return world.health.isDown ? Promise.reject(NETWORK()) : work.apply(port, args);
    };
    Object.assign(port, { [method]: broken });
  }

  it.each<[string, (world: World) => void]>([
    [
      'listing the issues',
      (w) => {
        breakAt(w, w.issueSource, 'listOpenIssues', 10 * MINUTE);
      },
    ],
    [
      'the start of a fix',
      (w) => {
        breakAt(w, w.workspace, 'prepareBranch', 10 * MINUTE);
      },
    ],
    [
      'the fix',
      (w) => {
        breakAt(w, w.fixer, 'fix', 10 * MINUTE);
      },
    ],
    [
      'the push',
      (w) => {
        breakAt(w, w.workspace, 'publish', 10 * MINUTE);
      },
    ],
    [
      'the pull request',
      (w) => {
        breakAt(w, w.pullRequests, 'findOrOpen', 10 * MINUTE);
      },
    ],
    [
      'the gate',
      (w) => {
        breakAt(w, w.gate, 'status', 10 * MINUTE);
      },
    ],
  ])('at %s waits, and goes on with the same work', async (_phase, arrange) => {
    const world = aNightWith('AX-1');
    arrange(world);

    expect(await (await shiftOn(world)).run()).toBe('SHIFT_OVER');

    const task = await world.ledger.get('AX-1');
    expect(task).toMatchObject({ status: 'READY', attempts: [{ number: 1 }] });
    expect(world.fixer.requests()).toHaveLength(1);
    expect(world.workspace.commitsOn('nightshift/AX-1')).toHaveLength(1);
    expect(world.workspace.pushes()).toHaveLength(1);
    expect(world.pullRequests.pullRequests()).toHaveLength(1);
    const waits = await eventsOf(world, 'shift.waiting', 'shift.continued');
    expect(waits).toMatchObject([
      { event: 'shift.waiting', data: { down: ['internet'], code: 'HTTP_NETWORK' } },
      { event: 'shift.continued', data: { services: ['internet'] } },
    ]);
    // It looks after 5, 10, 20 and 40 s, then every minute: back within a minute of the end of the outage.
    expect(waits[1]?.data.downMs).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(waits[1]?.data.downMs).toBeLessThanOrEqual(11 * MINUTE);
    expect(await eventsOf(world, 'retry.scheduled', 'task.failed', 'scout.failed')).toEqual([]);
  });

  it('runs a lost Scout round again at once, as the rest of the same round', async () => {
    const world = aNightWith('AX-1');
    breakAt(world, world.issueSource, 'listOpenIssues', 1_000);

    await (await shiftOn(world)).run();

    const [started] = await eventsOf(world, 'fix.started');
    expect(Date.parse(started?.ts ?? '') - NOW.getTime()).toBe(5_000);
    const rounds = await eventsOf(world, 'scout.started');
    expect(Date.parse(rounds[1]?.ts ?? '') - NOW.getTime()).toBe(30 * MINUTE);
  });

  it('does not count the waiting time against the deadline of the gate', async () => {
    const world = aNightWith('AX-1');
    // Longer than the ten minutes the gate has.
    breakAt(world, world.gate, 'status', 2 * HOUR);

    await (await shiftOn(world)).run();

    expect((await world.ledger.get('AX-1'))?.status).toBe('READY');
  });

  it('that lasts past SHIFT_END_TIME ends the night with a report and the task as it was', async () => {
    const world = aNightWith('AX-1', 'AX-2');
    breakAt(world, world.workspace, 'publish', 20 * HOUR);

    expect(await (await shiftOn(world, new Date(NOW.getTime() + HOUR))).run()).toBe('SHIFT_OVER');

    expect((await world.ledger.all()).map(({ status }) => status)).toEqual(['FIXED', 'QUEUED']);
    expect(world.clock.now().getTime()).toBe(NOW.getTime() + HOUR);
    expect(await eventsOf(world, 'shift.waiting_ended', 'task.parked')).toMatchObject([
      { data: { downMs: HOUR, services: ['internet'] } },
      { taskKey: 'AX-1', data: { status: 'FIXED', code: 'HTTP_NETWORK' } },
    ]);
    expect(world.publisher.reports()).toHaveLength(1);
  });

  it('does not pay for a step again after it once the budget is reached', async () => {
    const world = aNightWith('AX-1');
    let fixes = 0;
    // A network that breaks in every fix, and money that has run out in the first one.
    world.fixer.fix = async () => {
      fixes += 1;
      const data = { maxRunUsd: 2 };
      await world.runLog.append({ level: 'warn', event: COST_CAP_REACHED_EVENT, data });
      world.health.breakFor(MINUTE, 'internet');
      throw NETWORK();
    };

    const shift = await shiftOn(world, new Date(NOW.getTime() + HOUR));

    expect(await shift.run()).toBe('BUDGET_REACHED');
    expect(fixes).toBe(1);
    const asked = (await world.runLog.readAll()).filter(({ event }) => event === 'spend.recorded');
    expect(asked.length).toBeLessThanOrEqual(2);
  });

  it('waits for a Docker that was stopped', async () => {
    const world = aNightWith('AX-1');
    const run = world.testRunner.run.bind(world.testRunner);
    let isNew = true;
    world.testRunner.run = (commit) => {
      if (isNew) {
        isNew = false;
        world.health.breakFor(3 * MINUTE, 'docker');
        return Promise.reject(new PermanentError('DOCKER_NOT_RUNNING', 'Docker does not answer'));
      }
      return run(commit);
    };

    await (await shiftOn(world)).run();

    expect((await world.ledger.get('AX-1'))?.status).toBe('READY');
    expect(world.fixer.requests()).toHaveLength(1);
    expect(await eventsOf(world, 'shift.waiting')).toMatchObject([{ data: { down: ['docker'] } }]);
  });

  describe('when every service answers', () => {
    it('takes the task again at most three times, with a longer wait each time', async () => {
      const world = aNightWith('AX-1');
      world.workspace.publish = () => Promise.reject(new TransientError('GIT_REMOTE_FAILED', 'x'));

      expect(await (await shiftOn(world)).run()).toBe('CIRCUIT_OPEN');

      const retries = await eventsOf(world, 'retry.scheduled');
      expect(retries.map(({ data }) => [data.code, data.nextTry])).toEqual([
        ['GIT_REMOTE_FAILED', 2],
        ['GIT_REMOTE_FAILED', 3],
        ['GIT_REMOTE_FAILED', 4],
      ]);
      expect((await world.ledger.get('AX-1'))?.status).toBe('NEEDS_HUMAN');
      expect(world.fixer.requests()).toHaveLength(1);
    });

    it('does not take it again after a failure that stays', async () => {
      const world = aNightWith('AX-1');
      world.workspace.publish = () => Promise.reject(new PermanentError('GIT_AUTH', 'x'));

      await (await shiftOn(world)).run();

      expect(await eventsOf(world, 'retry.scheduled')).toEqual([]);
      expect(world.health.checks).toBe(0);
    });
  });

  it.each([
    ['a rate limit that outlasts it', 'RATE_LIMIT_OUTLASTS_SHIFT', 'RATE_LIMITED'],
    ['Maven files the sandbox lacks', 'MAVEN_OFFLINE_INCOMPLETE', 'TESTS_CANNOT_RUN'],
  ])(
    'ends the night for %s, with the task as it was and no counted failure',
    async (_what, code, ending) => {
      const world = aNightWith('AX-1', 'AX-2');
      world.testRunner.run = () => Promise.reject(new PermanentError(code, 'x'));

      expect(await (await shiftOn(world)).run()).toBe(ending);

      expect((await world.ledger.all()).map(({ status }) => status)).toEqual(['FIXED', 'QUEUED']);
      expect(await eventsOf(world, 'task.failed', 'shift.circuit_opened')).toEqual([]);
      expect(world.publisher.reports()).toHaveLength(1);
    },
  );
});
