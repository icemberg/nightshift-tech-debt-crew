import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import { ISSUE_TYPES, SEVERITIES } from '../../../src/domain/model/sonar-issue.ts';
import {
  RULES,
  SCOUT_DEFAULTS,
  aWorld,
  listCandidates,
  openedEarlier,
  pushedEarlier,
  scoutIssues,
  startRound,
} from '../../support/use-case-world.ts';

const KEYS = ['AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5'];

const issues: fc.Arbitrary<SonarIssue> = fc.record({
  key: fc.constantFrom(...KEYS, '../main', 'a b'),
  rule: fc.constantFrom(...RULES, 'java:S2095'),
  type: fc.constantFrom(...ISSUE_TYPES),
  severity: fc.constantFrom(...SEVERITIES),
  component: fc.constantFrom('src/A.java', 'gen/B.java', '../C.java'),
  line: fc.integer({ min: 1, max: 100 }),
  message: fc.string(),
  effortMinutes: fc.integer({ min: 0, max: 60 }),
  hasSecurityImpact: fc.boolean(),
});

const nights = fc.array(fc.array(issues, { maxLength: 12 }), { minLength: 1, maxLength: 4 });
const caps = fc.integer({ min: 1, max: 6 });

describe('ScoutIssues properties', () => {
  it('never queues an issue the policy rejects, never a key twice, never past the cap', async () => {
    await fc.assert(
      fc.property(nights, caps, async (runs, cap) => {
        const world = aWorld();
        const queued: string[] = [];
        for (const list of runs) {
          world.issueSource.setIssues(list);
          const result = await scoutIssues(world, { maxTasksPerNight: cap }).execute();
          queued.push(...result.queued);
        }

        const tasks = await world.ledger.all();
        expect(new Set(queued).size).toBe(queued.length);
        expect(tasks.length).toBeLessThanOrEqual(cap);
        expect(tasks.every((task) => SCOUT_DEFAULTS.policy.isSatisfiedBy(task.issue))).toBe(true);
        expect(tasks.every((task) => task.status === 'QUEUED')).toBe(true);
      }),
    );
  });

  it('never goes past the cap of a round or of the night, however often it restarts', async () => {
    const steps = fc.array(
      fc.record({ list: fc.array(issues, { maxLength: 12 }), isNewRound: fc.boolean() }),
      { minLength: 1, maxLength: 6 },
    );
    await fc.assert(
      fc.property(steps, caps, caps, async (runs, maxTasksPerScout, maxTasksPerNight) => {
        const world = aWorld();
        const options = { maxTasksPerScout, maxTasksPerNight };
        let before = 0;
        for (const { list, isNewRound } of runs) {
          world.issueSource.setIssues(list);
          if (isNewRound) {
            before = (await world.ledger.all()).length;
            await startRound(world);
          }

          await scoutIssues(world, options).execute();
          const again = await scoutIssues(world, options).execute();

          const count = (await world.ledger.all()).length;
          expect(again.queued).toEqual([]);
          expect(count - before).toBeLessThanOrEqual(maxTasksPerScout);
          expect(count).toBeLessThanOrEqual(maxTasksPerNight);
        }
      }),
    );
  });

  it('queues exactly what ListCandidates lists, and listing changes nothing', async () => {
    await fc.assert(
      fc.property(nights, caps, async (runs, maxTasksPerNight) => {
        const world = aWorld();
        for (const list of runs) {
          world.issueSource.setIssues(list);
          const tasksBefore = await world.ledger.all();
          const eventsBefore = await world.runLog.readAll();

          const { candidates, ...counts } = await listCandidates(world, {
            maxTasksPerNight,
          }).execute();

          expect(await world.ledger.all()).toEqual(tasksBefore);
          expect(await world.runLog.readAll()).toEqual(eventsBefore);
          const { queued, ...queuedCounts } = await scoutIssues(world, {
            maxTasksPerNight,
          }).execute();
          expect(queued).toEqual(candidates.map((issue) => issue.key));
          expect(queuedCounts).toEqual(counts);
        }
      }),
    );
  });

  it('never selects an issue an earlier night published, and publishes nothing', async () => {
    const keys = fc.subarray(KEYS);
    await fc.assert(
      fc.property(fc.array(issues, { maxLength: 12 }), keys, keys, async (list, pushed, opened) => {
        const world = aWorld();
        for (const key of pushed) {
          await pushedEarlier(world, key);
        }
        for (const key of opened) {
          await openedEarlier(world, key);
        }
        world.issueSource.setIssues(list);
        const before = [world.workspace.pushes(), world.pullRequests.pullRequests()];

        const { candidates } = await listCandidates(world).execute();
        const { queued } = await scoutIssues(world).execute();

        const published = new Set([...pushed, ...opened]);
        expect(candidates.filter((issue) => published.has(issue.key))).toEqual([]);
        expect(queued.filter((key) => published.has(key))).toEqual([]);
        expect([world.workspace.pushes(), world.pullRequests.pullRequests()]).toEqual(before);
      }),
    );
  });

  it('running it twice leaves the same ledger as running it once', async () => {
    await fc.assert(
      fc.property(fc.array(issues, { maxLength: 12 }), caps, async (list, cap) => {
        const once = aWorld();
        const twice = aWorld();
        for (const world of [once, twice]) {
          world.issueSource.setIssues(list);
        }

        await scoutIssues(once, { maxTasksPerNight: cap }).execute();
        await scoutIssues(twice, { maxTasksPerNight: cap }).execute();
        const second = await scoutIssues(twice, { maxTasksPerNight: cap }).execute();

        expect(await twice.ledger.all()).toEqual(await once.ledger.all());
        expect(second.queued).toEqual([]);
      }),
    );
  });
});
