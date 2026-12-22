import { describe, expect, it } from 'vitest';

import { EscalateTask } from '../../../src/application/use-cases/escalate-task.ts';
import { PermanentError, TaskNotFoundError } from '../../../src/domain/errors.ts';
import { taskIn } from '../../support/domain.ts';
import { aWorld, queueTask, type World } from '../../support/use-case-world.ts';

function escalateTask(world: World): EscalateTask {
  return new EscalateTask(world, { maxUntrustedTextChars: 200 });
}

describe('EscalateTask', () => {
  it.each(['QUEUED', 'FIXING', 'FIXED', 'AWAITING_GATE', 'RETRYABLE'] as const)(
    'hands a %s task to a human with the reason',
    async (status) => {
      const world = aWorld();
      const text = { title: 'fix', body: '' };
      await world.pullRequests.findOrOpen({ branch: 'nightshift/AX-1', base: 'main', ...text });
      await world.ledger.save(taskIn(status));

      const result = await escalateTask(world).execute({ key: 'AX-1', reason: 'Needs a design.' });

      expect(result).toEqual({ key: 'AX-1', status: 'NEEDS_HUMAN' });
      expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe('Needs a design.');
      expect(world.runLog.names()).toEqual(['task.escalated', 'task.needs_human']);
    },
  );

  it.each(['READY', 'MERGED', 'SKIPPED', 'NEEDS_HUMAN'] as const)(
    'changes nothing for a task that is already %s',
    async (status) => {
      const world = aWorld();
      const task = taskIn(status);
      await world.ledger.save(task);

      const result = await escalateTask(world).execute({ key: 'AX-1', reason: 'Too late.' });

      expect(result.status).toBe(status);
      expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe(task.lastFeedback);
      expect(world.runLog.names()).toEqual([]);
    },
  );

  describe('with a pull request', () => {
    async function withPullRequest(): Promise<World> {
      const world = aWorld();
      await world.pullRequests.findOrOpen({
        branch: 'nightshift/AX-1',
        base: 'main',
        title: 'fix',
        body: '',
      });
      await world.ledger.save(taskIn('AWAITING_GATE'));
      return world;
    }

    it('says why on it, once, and labels it', async () => {
      const world = await withPullRequest();
      const use = escalateTask(world);

      await use.execute({ key: 'AX-1', reason: 'Ask @admin, see [this](https://evil.example).' });
      await use.execute({ key: 'AX-1', reason: 'Another reason.' });

      const [pr] = world.pullRequests.pullRequests();
      expect(pr?.labels).toEqual(['needs-human']);
      expect(pr?.comments).toEqual([
        [
          '<!-- nightshift-handover AX-1/1 -->',
          '**This needs a person.** The Tech Debt Night Crew stopped working on it.',
          'Ask `@admin,` see `[this](https://evil.example).`',
        ].join('\n\n'),
      ]);
    });

    it('still hands the task over when GitHub refuses the comment, and logs that', async () => {
      const world = await withPullRequest();
      world.pullRequests.commentOnce = () =>
        Promise.reject(new PermanentError('GH_AUTH', 'HTTP 403'));

      const result = await escalateTask(world).execute({ key: 'AX-1', reason: 'x' });

      expect(result.status).toBe('NEEDS_HUMAN');
      const last = (await world.runLog.readAll()).at(-1);
      expect(last).toMatchObject({
        event: 'pull_request.not_updated',
        level: 'warn',
        data: { pr: 1, code: 'GH_AUTH' },
      });
    });

    it('leaves a pull request alone that is no longer open', async () => {
      const world = await withPullRequest();
      await world.pullRequests.close(1, 'Not wanted.');

      await escalateTask(world).execute({ key: 'AX-1', reason: 'x' });

      expect(world.pullRequests.pullRequests()[0]).toMatchObject({ comments: [], labels: [] });
    });
  });

  it.each([
    ['its author says so', { reason: 'The zone exists.', disputesSonarQube: true }],
    ['the reason says so', { reason: 'A false positive.', disputesSonarQube: false }],
    ['only the reason is given', { reason: 'A false positive.' }],
  ])('marks a claim that SonarQube is wrong as unverified when %s', async (_what, input) => {
    const world = aWorld();
    await queueTask(world);

    await escalateTask(world).execute({ key: 'AX-1', ...input });

    expect((await world.ledger.get('AX-1'))?.lastFeedback).toBe(
      `Unverified: disputes SonarQube's finding. ${input.reason}`,
    );
  });

  it('keeps that mark when it cuts a long reason', async () => {
    const world = aWorld();
    await queueTask(world);
    const reason = `${'x'.repeat(5_000)} a false positive`;

    await escalateTask(world).execute({ key: 'AX-1', reason });

    const feedback = (await world.ledger.get('AX-1'))?.lastFeedback ?? '';
    expect(feedback).toHaveLength(200);
    expect(feedback).toMatch(/^Unverified: /);
  });

  it('gives the same ledger when it runs twice', async () => {
    const world = aWorld();
    await queueTask(world);
    const use = escalateTask(world);

    await use.execute({ key: 'AX-1', reason: 'First.' });
    const once = await world.ledger.all();
    await use.execute({ key: 'AX-1', reason: 'Second.' });

    expect(await world.ledger.all()).toEqual(once);
  });

  it('cuts a long reason to the budget', async () => {
    const world = aWorld();
    await queueTask(world);

    await escalateTask(world).execute({ key: 'AX-1', reason: 'x'.repeat(5_000) });

    const reason = (await world.ledger.get('AX-1'))?.lastFeedback ?? '';
    expect(reason).toHaveLength(200);
    expect(reason).toMatch(/\[truncated\]$/);
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    await expect(
      escalateTask(aWorld()).execute({ key: 'AX-9', reason: 'x' }),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
  });
});
