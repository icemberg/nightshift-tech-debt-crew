import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { CLI_NIGHT, CliWorld } from '../../support/cli-world.ts';
import { readText } from '../../support/harness-fs.ts';
import { honestCrew } from '../../support/honest-crew.ts';
import { anApiIssue } from '../../support/sonar.ts';
import { tirionResult } from '../../support/tirion.ts';
import { APP, APP_FIXED } from '../../support/use-case-world.ts';

// shift.test.ts checks that a night without a webhook and a dry run send nothing. Only the first night here has an
// issue to fix, since every fix runs a lot of git beside the other suites.

describe('the reports of a shift', { timeout: 240_000 }, () => {
  const token = canaryMarker('webhook');
  const HOOK = { DISCORD_WEBHOOK_URL: `https://discord.example/api/webhooks/1/${token}` };
  let world: CliWorld | undefined;

  afterEach(async () => {
    await world?.close();
    world = undefined;
  });

  async function aNight(): Promise<CliWorld> {
    world = await CliWorld.create(HOOK, honestCrew);
    return world;
  }

  const textOf = (target: CliWorld, name: string): string =>
    readText(join(target.runsDir, CLI_NIGHT, name));

  it('writes both files and sends one message, which say the same, and none for a later report', async () => {
    const target = await aNight();
    const writeFiles = { [APP]: APP_FIXED };
    target.fakes.setScenario('tirion', {
      rules: [{ args: [], exitCode: 0, stdout: tirionResult(), writeFiles }],
    });
    target.sonar.setIssues([anApiIssue({ key: 'AX-1' })]);
    target.passEveryGate();

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(textOf(target, 'morning-report.md')).toContain('| READY | 1 |');
    const page = textOf(target, 'morning-report.html');
    expect(page).toContain('<dt>Ready for review</dt> <dd class="ok">1</dd>');
    expect(page).toContain('The crew worked through the queue.');
    expect(page).toContain(' IST, UTC+05:30');
    expect(page).not.toContain('Built afterwards');
    expect(target.sender.posts).toHaveLength(1);
    const { content } = target.sender.posts[0]!.body as { content: string };
    expect(content).toContain('1 issue taken: 1 ready for review, 0 need a human');
    expect(content).toContain('https://github.com/icemberg/sample-java/pulls');
    const log = textOf(target, 'events.jsonl');
    expect(log.indexOf('report.discord_sent')).toBeLessThan(log.indexOf('report.published'));
    expect(text + page + log + content).not.toContain(token);

    // What a second shift of this night, or one that was resumed, does at its end.
    const again = { shiftDate: CLI_NIGHT, narrative: 'Another shift.' };
    await target.crew().publishReport.execute(again);

    expect(target.sender.posts).toHaveLength(1);
    expect(textOf(target, 'morning-report.html')).toContain('Another shift.');
  });

  it('sends none in a shift that goes on after a crash in the middle of sending', async () => {
    const target = await aNight();
    const { runLog } = target.crew();
    for (const event of ['shift.started', 'report.discord_sending']) {
      await runLog.append({ level: 'info', event, data: {} });
    }

    const { exitCode } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(target.sender.posts).toEqual([]);
    expect(textOf(target, 'morning-report.md')).toContain('The crew restarted once');
  });

  it('ends well when Discord refuses the webhook, and says so only in the log', async () => {
    const target = await aNight();
    target.sender.willFail(new PermanentError('HTTP_404', 'discord.report: HTTP 404'));

    const { exitCode, text } = await target.run(['shift']);

    expect(exitCode).toBe(0);
    expect(text).toContain('The shift is over: SHIFT_END_TIME came');
    expect(target.sender.posts).toHaveLength(1);
    expect(textOf(target, 'morning-report.html')).toContain('Nothing went wrong.');
    const log = textOf(target, 'events.jsonl');
    expect(log).toContain('"code":"HTTP_404"');
    expect(log).toContain('report.published');
    expect(text + log).not.toContain(token);
  });
});
