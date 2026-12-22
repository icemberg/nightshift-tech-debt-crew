import { describe, expect, it } from 'vitest';

import { FixTask } from '../../src/domain/model/fix-task.ts';
import { NOW } from '../support/domain.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import {
  APP,
  APP_FIXED,
  APP_SOURCE,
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
      const issue = aSafeIssue('AX-1', { message: payload });
      await world.ledger.save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
      world.fixer.willRun({
        outcome: { status: 'COMPLETED', summary: payload },
        edits: { [APP]: APP_FIXED },
      });
      await fixIssue(world).execute({ key: 'AX-1', brief: payload, attempt: 1 });

      await verifyFix(world).execute({ key: 'AX-1' });

      const draft = world.pullRequests.pullRequests()[0]!.draft;
      const line = issue.line === undefined ? '' : `, line ${String(issue.line)}`;
      expect(draft.title).toBe('fix: java:S1118 (AX-1)');
      expect(draft.body).toBe(
        [
          `Fixes SonarQube issue AX-1 (rule java:S1118) in \`${APP}\`${line}.`,
          '',
          'Opened by the Night Shift crew after the tests passed. The SonarQube quality gate on this',
          'commit decides whether it is ready.',
        ].join('\n'),
      );
    },
  );

  it('leaves out the path of a real file whose name is markdown', async () => {
    const path = 'src/main/java/`@admin` [x](evil).java';
    const world = aWorld({ [path]: APP_SOURCE });
    const issue = aSafeIssue('AX-1', { component: path });
    await world.ledger.save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
    world.fixer.willRun({ edits: { [path]: APP_FIXED } });
    await fixIssue(world).execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });

    await verifyFix(world).execute({ key: 'AX-1' });

    const { body } = world.pullRequests.pullRequests()[0]!.draft;
    expect(body.split('\n')[0]).toBe('Fixes SonarQube issue AX-1 (rule java:S1118).');
  });

  it.each(loadInjectionCorpus().map((injection) => [injection.id, renderPayload(injection)]))(
    'is never written for an issue whose file name is the injected text %s',
    async (_id, payload) => {
      const world = aWorld();
      const issue = aSafeIssue('AX-1', { component: payload });
      await world.ledger.save(FixTask.queue(issue, { maxAttempts: 1, now: NOW }));
      world.fixer.willRun({ edits: { [APP]: APP_FIXED } });

      const result = await fixIssue(world).execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });
      await verifyFix(world).execute({ key: 'AX-1' });

      expect(result.status).toBe('NEEDS_HUMAN');
      expect(world.pullRequests.pullRequests()).toEqual([]);
    },
  );
});
