import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { rateLimitWaiter } from '../../../src/application/rate-limits.ts';
import {
  PermanentError,
  RateLimitedError,
  TransientError,
  type InfrastructureError,
} from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { DISCORD_WAITING_EVENT } from '../../../src/domain/policies/discord-record.ts';
import type { Report } from '../../../src/domain/ports/report-publisher.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';
import { DiscordReportPublisher } from '../../../src/infrastructure/report/discord-report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { anIssue, NOW, taskIn } from '../../support/domain.ts';
import { FakeHttpSender } from '../../support/fakes/fake-http-sender.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';
import { readText } from '../../support/harness-fs.ts';
import { firstNight, reportOf, TIME_ZONE } from '../../support/report.ts';

const HOOK = 'https://discord.example/api/webhooks/1/the-token?thread_id=7';
const PULLS = 'https://github.com/icemberg/jfreechart/pulls';
const fileAt = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

interface Payload {
  readonly content: string;
  readonly allowed_mentions: unknown;
  readonly flags: number;
}

function aChannel(secrets: readonly string[] = []) {
  const clock = new FixedClock();
  const runLog = new InMemoryRunLog(clock);
  const sender = new FakeHttpSender();
  const publisher = (): DiscordReportPublisher =>
    new DiscordReportPublisher(sender, runLog, {
      ...{ webhookUrl: HOOK, pullRequestsUrl: PULLS, timeZone: TIME_ZONE },
      redactor: new SecretRedactor(secrets),
      createWaiter: () => {
        const endsAt = new Date(clock.now().getTime() + 600_000);
        return rateLimitWaiter({ clock, runLog, endsAt, event: DISCORD_WAITING_EVENT });
      },
    });
  const payloads = (): readonly Payload[] => sender.posts.map(({ body }) => body as Payload);
  return { clock, runLog, sender, publisher, payloads };
}

async function payloadOf(report: Report, secrets: readonly string[] = []): Promise<Payload> {
  const { publisher, payloads } = aChannel(secrets);
  await publisher().publish(report);
  const [payload] = payloads();
  expect(payload).toBeDefined();
  return payload!;
}

describe('DiscordReportPublisher', () => {
  it('sends the golden message of the first night, and can ping nobody', async () => {
    const path = fileAt('../../../runs/2026-12-21/events.jsonl');
    const log = new JsonlRunLog({ path, clock: new FixedClock(), secrets: [] });
    const golden = readText(fileAt('../../support/fixtures/night-2026-12-21/discord.json'));

    const payload = await payloadOf(await (await firstNight(log)).rebuild('2026-12-21'));

    expect(payload).toEqual(JSON.parse(golden));
  });

  it('asks Discord to say whether the message was saved, and keeps the rest of the address', async () => {
    const { publisher, sender } = aChannel();

    await publisher().publish(reportOf([]));

    expect(sender.posts).toMatchObject([{ name: 'discord.report', url: `${HOOK}&wait=true` }]);
  });

  it('is short on a night in which nothing needs a person and nothing went wrong', async () => {
    const { content } = await payloadOf(reportOf([taskIn('READY')]));

    expect(content.split('\n')).toEqual([
      '**Tech Debt Night Crew, night of 2026-01-01**',
      '1 issue taken: 1 ready for review, 0 need a human, 0 merged. $0.25 billable, $1.25 covered.',
      '',
      '**Needs you:** nothing.',
      '**What went wrong:** nothing.',
      PULLS,
    ]);
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[click](https://evil.example) https://evil.example',
    '@everyone @here <@123> <@&456>',
    '**bold** `code` ||spoiler|| ~~x~~',
    '# Heading\n> quote\n- item',
    'x'.repeat(5_000),
    '*_[]~|'.repeat(1_000),
  ])('keeps %.40s as short, dead text', async (attack) => {
    const tasks = Array.from({ length: 5 }, (_, n) =>
      FixTask.queue(
        anIssue({ key: `AX-${String(n)}`, message: `${attack} ${String(n)}`, rule: attack }),
        {
          maxAttempts: 2,
          now: NOW,
        },
      ).transition({ type: 'escalate', reason: attack }, NOW),
    );
    const flagged = [{ key: 'AX-9', title: attack, pullRequestUrl: attack, reasons: [attack] }];

    const payload = await payloadOf(
      reportOf(tasks, { narrative: attack, reviews: { flagged, unchecked: 0 } }),
    );

    const { content } = payload;
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.flags).toBe(4);
    expect(content.length).toBeLessThanOrEqual(2_000);
    expect(content).toContain(
      '**Needs you: 5 issues to decide, 1 pull request to review carefully**',
    );
    expect(content.match(/^- /gm)).toHaveLength(4);
    expect(content).toContain('- and 3 more');
    expect(content.endsWith(PULLS)).toBe(true);
    const live = content.replace(PULLS, '').replaceAll(/`[^`]*`/g, '');
    expect(live).not.toMatch(/[@<]|:\/\/|^#+ |^> |(?<!\\)\|\||(?<!\\)~~/m);
  });

  it('removes a secret that got into the text', async () => {
    const task = FixTask.queue(anIssue({ message: 'The key is s3cret*value.' }), {
      ...{ maxAttempts: 2, now: NOW },
    }).transition({ type: 'escalate', reason: 'x' }, NOW);

    expect((await payloadOf(reportOf([task]), ['s3cret*value'])).content).not.toContain('s3cret');
  });

  describe('once per night', () => {
    it('sends nothing the second time, also when the report has changed', async () => {
      const { publisher, sender, runLog } = aChannel();

      expect(await publisher().publish(reportOf([]))).toBe('SENT');
      expect(await publisher().publish(reportOf([], { narrative: 'More.' }))).toBe('ALREADY_SENT');

      expect(sender.posts).toHaveLength(1);
      expect(runLog.names()).toEqual(['report.discord_sending', 'report.discord_sent']);
    });

    it('sends nothing after a crash between the call and its record', async () => {
      const { publisher, sender, runLog } = aChannel();
      await runLog.append({ level: 'info', event: 'report.discord_sending', data: {} });

      expect(await publisher().publish(reportOf([]))).toBe('ALREADY_SENT');
      expect(sender.posts).toEqual([]);
    });

    it.each<[string, InfrastructureError, boolean]>([
      ['the webhook is gone', new PermanentError('HTTP_404', 'x'), false],
      ['the webhook is refused', new PermanentError('HTTP_AUTH', 'x'), false],
      [
        'the name is not known',
        new TransientError('HTTP_NETWORK', 'x', { context: { reason: 'ENOTFOUND' } }),
        false,
      ],
      [
        'the connection breaks',
        new TransientError('HTTP_NETWORK', 'x', { context: { reason: 'ECONNRESET' } }),
        true,
      ],
      ['the answer does not come', new TransientError('HTTP_TIMEOUT', 'x'), true],
      ['the server fails', new TransientError('HTTP_500', 'x'), true],
    ])('when %s, it logs that and ends well', async (_what, error, mayHaveArrived) => {
      const { publisher, sender, runLog } = aChannel();
      sender.willFail(error);

      expect(await publisher().publish(reportOf([]))).toBe('NOT_SENT');
      const again = await publisher().publish(reportOf([]));

      expect((await runLog.readAll())[1]).toMatchObject({
        event: 'report.discord_failed',
        level: 'warn',
        data: { code: error.code, mayHaveArrived },
      });
      expect(again).toBe(mayHaveArrived ? 'ALREADY_SENT' : 'SENT');
      expect(sender.posts).toHaveLength(mayHaveArrived ? 1 : 2);
    });
  });

  it('waits as asked on a rate limit, then sends the same message', async () => {
    const { publisher, sender, runLog, clock, payloads } = aChannel();
    sender.willFail(
      new RateLimitedError('discord', 7_000),
      new RateLimitedError('discord', 90_000),
    );

    expect(await publisher().publish(reportOf([]))).toBe('SENT');

    expect(clock.now().getTime() - NOW.getTime()).toBe(97_000);
    expect(new Set(payloads().map(({ content }) => content)).size).toBe(1);
    expect(runLog.names()).toEqual([
      'report.discord_sending',
      ...['report.discord_waiting', 'report.discord_waiting'],
      'report.discord_sent',
    ]);
  });

  it('gives up on a rate limit of more than ten minutes, and may try again later', async () => {
    const { publisher, sender, runLog, clock } = aChannel();
    sender.willFail(new RateLimitedError('discord', 601_000));

    expect(await publisher().publish(reportOf([]))).toBe('NOT_SENT');
    expect(clock.now()).toEqual(NOW);
    expect(await publisher().publish(reportOf([]))).toBe('SENT');
    expect(JSON.stringify(await runLog.readAll())).not.toMatch(/the-token|discord\.example/);
  });

  it('does not hide a bug', async () => {
    const { publisher, sender } = aChannel();
    const bug = new Error('a bug');
    sender.willFail(bug);

    expect(await rejectionOf(publisher().publish(reportOf([])))).toBe(bug);
  });
});
