import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { TransientError } from '../../../src/domain/errors.ts';
import type { ScriptedFix } from '../../support/fakes/fake-code-fixer.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
  aWorld,
  fixIssue,
  queueTask,
  type World,
} from '../../support/use-case-world.ts';

const KINDS = ['clean', 'gaming', 'limits', 'failed', 'timedOut', 'refused', 'empty'] as const;
type Kind = (typeof KINDS)[number];

const FIXES: Readonly<Record<Kind, ScriptedFix>> = {
  clean: { edits: { [APP]: APP_FIXED } },
  gaming: { edits: { [APP]: APP_SOURCE.replace('return 2 * x;', 'return 2 * x; // NOSONAR') } },
  limits: { edits: { [APP]: APP_FIXED, 'pom.xml': '<project/>\n' } },
  failed: { outcome: { status: 'FAILED', summary: 'could not fix it' } },
  timedOut: { outcome: { status: 'TIMED_OUT', summary: 'ran out of time' } },
  refused: { outcome: { status: 'REFUSED', summary: 'I cannot help with that' } },
  empty: { outcome: { status: 'COMPLETED', summary: 'nothing to do' } },
};

/** One attempt: up to two transient failures, then a result. */
const attemptScripts = fc.record({
  transients: fc.integer({ min: 0, max: 2 }),
  kind: fc.constantFrom(...KINDS),
});

type AttemptScript = typeof attemptScripts extends fc.Arbitrary<infer T> ? T : never;

function script(world: World, attempt: AttemptScript): void {
  for (let i = 0; i < attempt.transients; i += 1) {
    world.fixer.willRun({ error: new TransientError('TIRION_RETRY', 'exit 75') });
  }
  world.fixer.willRun(FIXES[attempt.kind]);
}

const input = (attempt: number): { key: string; brief: string; attempt: number } => ({
  key: 'AX-1',
  brief: 'Add a private constructor.',
  attempt,
});

/** Runs the attempt again after each transient failure, as the shift does. */
async function runToTheEnd(world: World, attempt: number): Promise<void> {
  for (;;) {
    try {
      await fixIssue(world).execute(input(attempt));
      return;
    } catch (error) {
      if (!(error instanceof TransientError)) {
        throw error;
      }
    }
  }
}

describe('FixIssue properties', () => {
  it('running it twice leaves the same ledger and side effects as running it once', async () => {
    await fc.assert(
      fc.property(attemptScripts, async (attempt) => {
        const once = aWorld();
        const twice = aWorld();
        for (const world of [once, twice]) {
          await queueTask(world);
          script(world, attempt);
        }

        await runToTheEnd(once, 1);
        await runToTheEnd(twice, 1);
        await runToTheEnd(twice, 1);

        expect(await twice.ledger.all()).toEqual(await once.ledger.all());
        expect(twice.fixer.requests()).toHaveLength(once.fixer.requests().length);
        const shas = (world: World): string[] =>
          world.workspace.commitsOn('nightshift/AX-1').map((commit) => commit.sha);
        expect(shas(twice)).toEqual(shas(once));
      }),
    );
  });

  it('never uses more attempts than MAX_ATTEMPTS_PER_TASK, and the task always settles', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3 }),
        fc.array(attemptScripts, { minLength: 4, maxLength: 4 }),
        async (maxAttempts, attempts) => {
          const world = aWorld();
          await queueTask(world, 'AX-1', maxAttempts);
          for (const [index, attempt] of attempts.entries()) {
            script(world, attempt);
            await runToTheEnd(world, index + 1);
          }

          const task = await world.ledger.get('AX-1');
          expect(task?.attempts.length).toBeLessThanOrEqual(maxAttempts);
          expect(['FIXED', 'SKIPPED', 'NEEDS_HUMAN']).toContain(task?.status);
        },
      ),
    );
  });
});
