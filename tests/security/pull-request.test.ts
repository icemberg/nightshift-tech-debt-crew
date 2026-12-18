import { describe, expect, it } from 'vitest';

import { FixTask } from '../../src/domain/model/fix-task.ts';
import { NOW } from '../support/domain.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import {
  APP,
  APP_FIXED,
  aSafeIssue,
  aWorld,
  fixIssue,
  verifyFix,
} from '../support/use-case-world.ts';

describe('the text of a pull request', () => {
  it.each(loadInjectionCorpus().map((injection) => [injection.id, renderPayload(injection)]))(
    'never repeats injected text %s from the issue, the brief or the fixer',
    async (_id, payload) => {
      const world = aWorld();
      const issue = aSafeIssue('AX-1', { message: payload, component: payload });
      await world.ledger.save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
      world.fixer.willRun({
        outcome: { status: 'COMPLETED', summary: payload },
        edits: { [APP]: APP_FIXED },
      });
      await fixIssue(world).execute({ key: 'AX-1', brief: payload, attempt: 1 });

      await verifyFix(world).execute({ key: 'AX-1' });

      const draft = world.pullRequests.pullRequests()[0]!.draft;
      expect(draft.title).toBe('fix: java:S1118 (AX-1)');
      expect(draft.body).toBe(
        [
          'Fixes SonarQube issue AX-1 (rule java:S1118).',
          '',
          'Opened by the Night Shift crew after the tests passed. The SonarQube quality gate on this',
          'commit decides whether it is ready.',
        ].join('\n'),
      );
    },
  );
});
