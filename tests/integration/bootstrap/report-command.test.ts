import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runCli } from '../../../src/bootstrap/cli.ts';
import { createShiftLock } from '../../../src/bootstrap/container.ts';
import { loadConfig } from '../../../src/config/schema.ts';
import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { FetchHttpClient } from '../../../src/infrastructure/http/fetch-http-client.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { CliWorld } from '../../support/cli-world.ts';
import { NOW } from '../../support/domain.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { closeServer, listenOnLoopback, readBody } from '../../support/http-stub.ts';
import { aSafeIssue } from '../../support/use-case-world.ts';

const NIGHT = '2026-02-02';

describe('the report of an earlier night', { timeout: 60_000 }, () => {
  const token = canaryMarker('webhook');
  const HOOK = { DISCORD_WEBHOOK_URL: `https://discord.example/api/webhooks/1/${token}` };
  let world: CliWorld;

  beforeEach(async () => {
    world = await CliWorld.create();
  });

  afterEach(async () => {
    await world.close();
  });

  /** One issue that needs a person, and the words of that night's Reporter. */
  async function seed(): Promise<void> {
    const { ledger, runLog } = world.crew(NIGHT);
    const task = FixTask.queue(aSafeIssue('AX-1'), { maxAttempts: 2, now: NOW });
    await ledger.save(task.transition({ type: 'escalate', reason: 'Needs a design.' }, NOW));
    await runLog.append({ level: 'info', event: 'shift.started', data: {} });
    const data = { id: NIGHT, narrative: 'A short night.', crew: ['scout: some:model'] };
    await runLog.append({ level: 'info', event: 'report.published', data });
  }

  const fileOf = (name: string): string => join(world.runsDir, NIGHT, name);
  const run = (option: string) => world.run(['report', NIGHT, option], HOOK);

  describe('--html', () => {
    it('builds the page from the log and the ledger, and changes nothing else', async () => {
      await seed();
      const log = readText(fileOf('events.jsonl'));

      const { exitCode, text } = await run('--html');

      expect(exitCode).toBe(0);
      expect(text).toBe(`Night ${NIGHT}: the page is ${fileOf('morning-report.html')}`);
      const page = readText(fileOf('morning-report.html'));
      expect(page).toContain('1 issue needs your decision');
      expect(page).toContain('Built afterwards');
      expect(page).toContain('A short night.');
      expect(page).toContain('scout: some:model');
      expect(page).toContain('03:30 to 03:30 IST, UTC+05:30');
      expect(readText(fileOf('events.jsonl'))).toBe(log);
      expect(fileExists(fileOf('morning-report.md'))).toBe(false);
      expect(world.sender.posts).toEqual([]);
      expect(world.model.requests()).toEqual([]);
      // Neither gh nor Tirion.
      expect(world.fakes.calls()).toEqual([]);
    });

    it('writes the same bytes when it runs twice', async () => {
      await seed();
      await run('--html');
      const first = readText(fileOf('morning-report.html'));

      await run('--html');

      expect(readText(fileOf('morning-report.html'))).toBe(first);
    });
  });

  describe('--discord', () => {
    const names = async (): Promise<readonly string[]> =>
      (await world.crew(NIGHT).runLog.readAll())
        .map(({ event }) => event)
        .filter((event) => event.startsWith('report.discord'));

    it('sends the message once, notes it in the log of that night, and then refuses', async () => {
      await seed();

      const first = await run('--discord');
      const second = await run('--discord');

      expect(first).toEqual({ exitCode: 0, text: `Night ${NIGHT}: the message went to Discord` });
      expect(second).toEqual({
        exitCode: 1,
        text: `Night ${NIGHT}: nothing was sent, since its message went to Discord before`,
      });
      expect(world.sender.posts).toHaveLength(1);
      expect((world.sender.posts[0]?.body as { content: string }).content).toContain(
        '**Needs you: 1 issue to decide**',
      );
      expect(await names()).toEqual(['report.discord_sending', 'report.discord_sent']);
      expect(readText(fileOf('events.jsonl'))).not.toContain(token);
    });

    it('reaches a webhook over HTTP, and shows nobody its address', async () => {
      await seed();
      const { server, origin } = await listenOnLoopback();
      const received: string[] = [];
      server.on('request', (request, response) => {
        void readBody(request).then((body) => {
          received.push(`${request.method ?? ''} ${request.url ?? ''} ${body}`);
          response.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"1"}');
        });
      });
      const client = new FetchHttpClient();
      const sender: typeof world.platform.sender = {
        post: (request) =>
          client.post({ ...request, url: request.url.replace('https://discord.example', origin) }),
      };

      const { exitCode, text } = await runCli(
        ['report', NIGHT, '--discord'],
        { ...world.env, ...HOOK },
        { ...world.platform, sender },
      );
      await closeServer(server);

      expect(exitCode).toBe(0);
      expect(text).not.toContain(token);
      expect(received).toHaveLength(1);
      expect(received[0]).toMatch(/^POST \/api\/webhooks\/1\/canary-webhook-[\w-]+\?wait=true \{/);
      expect(received[0]).toContain('"allowed_mentions":{"parse":[]}');
    });

    it('may be run again after Discord refused the message', async () => {
      await seed();
      world.sender.willFail(new PermanentError('HTTP_404', 'discord.report: HTTP 404'));

      const refused = await run('--discord');
      const again = await run('--discord');

      expect(refused).toEqual({
        exitCode: 1,
        text: `Night ${NIGHT}: Discord did not take the message (HTTP_404). Check DISCORD_WEBHOOK_URL, then run this again`,
      });
      expect(again.exitCode).toBe(0);
      expect(world.sender.posts).toHaveLength(2);
    });

    it('is not sent again when nobody can say whether it arrived', async () => {
      await seed();
      world.sender.willFail(new TransientError('HTTP_TIMEOUT', 'discord.report: timed out'));

      const first = await run('--discord');
      const second = await run('--discord');

      expect(first.exitCode).toBe(1);
      expect(first.text).toContain('(HTTP_TIMEOUT). It may have arrived, so it is not sent again');
      expect(second.exitCode).toBe(1);
      expect(second.text).toContain('an earlier try may have arrived');
      expect(world.sender.posts).toHaveLength(1);
    });

    it('sends one message when it is started twice at once', async () => {
      await seed();

      const results = await Promise.all([run('--discord'), run('--discord')]);

      expect(results.map(({ exitCode }) => exitCode).toSorted()).toEqual([0, 1]);
      expect(world.sender.posts).toHaveLength(1);
    });

    it('refuses while a shift runs', async () => {
      await seed();
      const lock = createShiftLock(loadConfig(world.env), world.platform);
      await lock.acquire(NIGHT, () => undefined);

      const { exitCode, text } = await run('--discord');
      await lock.release();

      expect(exitCode).toBe(1);
      expect(text).toMatch(/^Nothing was sent: a shift runs \(night /);
      expect(world.sender.posts).toEqual([]);
    });

    it('says so when no webhook is set', async () => {
      await seed();

      expect(await world.run(['report', NIGHT, '--discord'])).toEqual({
        exitCode: 1,
        text: 'Nothing was sent: DISCORD_WEBHOOK_URL is not set',
      });
      expect(await names()).toEqual([]);
    });
  });

  it.each(['--html', '--discord'])(
    '%s writes nothing for a night without a record',
    async (option) => {
      expect(await run(option)).toEqual({
        exitCode: 1,
        text: `Night ${NIGHT}: nothing was recorded`,
      });
      expect(fileExists(join(world.runsDir, NIGHT))).toBe(false);
      expect(fileExists(world.stateDir)).toBe(false);
      expect(world.sender.posts).toEqual([]);
    },
  );

  it.each([
    ['report', '--html'],
    ['report', '--discord'],
    ['report', '../../secrets', '--html'],
    ['report', NIGHT, '--now'],
    ['report', NIGHT, '--html', '--discord'],
  ])('refuses the arguments %j %j %j with its usage', async (...args: string[]) => {
    const { exitCode, text } = await world.run(args, HOOK);

    expect(exitCode).toBe(2);
    expect(text).toMatch(/^Usage: /);
    expect(world.sender.posts).toEqual([]);
  });
});
