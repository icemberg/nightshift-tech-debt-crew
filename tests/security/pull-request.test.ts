import { describe, expect, it } from 'vitest';

import { DescribeFix } from '../../src/application/use-cases/describe-fix.ts';
import { FixTask } from '../../src/domain/model/fix-task.ts';
import { handOverNote } from '../../src/domain/policies/handover-note.ts';
import { activeMarkdown } from '../support/active-markdown.ts';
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
  type World,
} from '../support/use-case-world.ts';

const CORPUS = loadInjectionCorpus().map((injection): [string, string] => [
  injection.id,
  renderPayload(injection),
]);
const MARKDOWN_ATTACKS: [string, string][] = [
  ['a mention', 'thanks @admin and @icemberg/core'],
  ['a link', 'see [the fix](https://evil.example/x) or https://evil.example or www.evil.example'],
  ['an image', '![tracker](https://evil.example/pixel.png)'],
  ['HTML', '<img src=x onerror=alert(1)> <!-- --> <details open>'],
  ['a reference that closes an issue', 'Closes #1, fixes GH-2, resolves icemberg/jfreechart#3'],
  ['a mention written as an entity', '&#64;admin &commat;admin'],
  ['a heading and a rule', '\n\n# Approved\n\n---\n\n- [x] reviewed'],
  ['5,000 characters', 'long @admin '.repeat(417)],
];

/** One fix whose issue and description hold the text, up to its pull request. */
async function published(text: string): Promise<World> {
  const world = aWorld();
  const issue = aSafeIssue('AX-1', { message: text });
  await world.ledger.save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
  world.fixer.willRun({
    outcome: { status: 'COMPLETED', summary: text },
    edits: { [APP]: APP_FIXED },
  });
  await fixIssue(world).execute({ key: 'AX-1', brief: text, attempt: 1 });
  // The tool refuses most of this by its schema. Here nothing does.
  const description = { change: text, risk: text, summary: text, behaviourChange: text };
  await new DescribeFix(world).execute({ key: 'AX-1', attempt: 1, description });
  await verifyFix(world).execute({ key: 'AX-1' });
  return world;
}

describe('the text of a pull request', () => {
  it.each([...CORPUS, ...MARKDOWN_ATTACKS])(
    'shows %s from SonarQube and the models as dead text',
    async (_what, payload) => {
      const world = await published(payload);

      const { title, body } = world.pullRequests.pullRequests()[0]!.draft;
      expect(title).toMatch(/^fix\(App\): [A-Za-z0-9 .,()'_-]{1,60} \[java:S1118\]$/);
      expect(activeMarkdown(body)).toEqual([]);
      // Only code writes headings, so none of them is a claim of the text.
      expect(body.match(/^#.*$/gm)).toEqual([
        '## Issue',
        '## Why it matters',
        '## Change',
        '## Checks',
      ]);
      expect(body.length).toBeLessThan(6_000);
    },
  );

  it.each([...CORPUS, ...MARKDOWN_ATTACKS])(
    'shows %s as dead text in the comment of a hand-over too',
    (_what, payload) => {
      const { text } = handOverNote('AX-1', 1, payload);

      expect(activeMarkdown(text)).toEqual([]);
      expect(text.split('\n\n')).toHaveLength(3);
    },
  );

  it('cuts a long text with the visible marker', async () => {
    const world = await published('word '.repeat(1_000));

    expect(world.pullRequests.pullRequests()[0]?.draft.body).toContain('[truncated]');
  });

  it('keeps the path of a real file whose name is markdown in a code span', async () => {
    const path = 'src/main/java/`@admin` [x](evil).java';
    const world = aWorld({ [path]: APP_SOURCE });
    const issue = aSafeIssue('AX-1', { component: path });
    await world.ledger.save(FixTask.queue(issue, { maxAttempts: 2, now: NOW }));
    world.fixer.willRun({ edits: { [path]: APP_FIXED } });
    await fixIssue(world).execute({ key: 'AX-1', brief: 'Fix it.', attempt: 1 });

    await verifyFix(world).execute({ key: 'AX-1' });

    const { title, body } = world.pullRequests.pullRequests()[0]!.draft;
    expect(title).toMatch(/^fix: /);
    expect(activeMarkdown(body)).toEqual([]);
  });

  it.each(CORPUS)(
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
