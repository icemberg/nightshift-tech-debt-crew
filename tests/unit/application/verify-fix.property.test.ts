import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { GateAnalysis } from '../../../src/domain/policies/gate-result.ts';
import {
  analysis,
  aWorld,
  fixedTask,
  verifyFix,
  type World,
} from '../../support/use-case-world.ts';

const OTHER = 'd'.repeat(40);

type GateStep = 'own-passed' | 'own-failed' | 'other-passed' | 'other-failed';

/** What SonarQube reports: maybe one analysis first, then a final one that stays. */
const scenarios = fc.record({
  testsPass: fc.boolean(),
  autoMerge: fc.boolean(),
  gate: fc.array(
    fc.constantFrom<GateStep>('own-passed', 'own-failed', 'other-passed', 'other-failed'),
    { maxLength: 2 },
  ),
});

function analysisFor(step: GateStep, sha: string): GateAnalysis {
  const [whose, status] = step.split('-') as ['own' | 'other', 'passed' | 'failed'];
  return analysis(whose === 'own' ? sha : OTHER, status === 'passed' ? 'PASSED' : 'FAILED');
}

async function arranged(
  scenario: typeof scenarios extends fc.Arbitrary<infer T> ? T : never,
): Promise<World> {
  const world = aWorld();
  const sha = await fixedTask(world);
  if (!scenario.testsPass) {
    world.testRunner.willReport({ status: 'FAILED', output: 'AppTest failed' });
  }
  world.gate.analyse(1, ...scenario.gate.map((step) => analysisFor(step, sha)));
  return world;
}

describe('VerifyFix properties', () => {
  it('running it twice leaves the same ledger and side effects as running it once', async () => {
    await fc.assert(
      fc.property(scenarios, async (scenario) => {
        const once = await arranged(scenario);
        const twice = await arranged(scenario);
        const options = { autoMerge: scenario.autoMerge };

        await verifyFix(once, options).execute({ key: 'AX-1' });
        await verifyFix(twice, options).execute({ key: 'AX-1' });
        await verifyFix(twice, options).execute({ key: 'AX-1' });

        expect(await twice.ledger.all()).toEqual(await once.ledger.all());
        expect(twice.workspace.pushes()).toEqual(once.workspace.pushes());
        expect(twice.pullRequests.pullRequests()).toEqual(once.pullRequests.pullRequests());
      }),
    );
  });

  it('only reports READY or MERGED when its own commit PASSED the gate', async () => {
    await fc.assert(
      fc.property(scenarios, async (scenario) => {
        const world = await arranged(scenario);

        const result = await verifyFix(world, { autoMerge: scenario.autoMerge }).execute({
          key: 'AX-1',
        });

        if (result.status === 'READY' || result.status === 'MERGED') {
          expect(scenario.testsPass).toBe(true);
          expect(scenario.gate).toContain('own-passed');
        }
      }),
    );
  });
});
