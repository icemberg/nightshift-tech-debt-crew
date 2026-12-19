import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import { ISSUE_TYPES, SEVERITIES } from '../../../src/domain/model/sonar-issue.ts';
import {
  RULES,
  SCOUT_DEFAULTS,
  aWorld,
  listCandidates,
  scoutIssues,
} from '../../support/use-case-world.ts';

const issues: fc.Arbitrary<SonarIssue> = fc.record({
  key: fc.constantFrom('AX-1', 'AX-2', 'AX-3', 'AX-4', 'AX-5', '../main', 'a b'),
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
