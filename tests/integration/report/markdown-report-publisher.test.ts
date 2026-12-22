import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { BuildNightSummary } from '../../../src/application/use-cases/build-night-summary.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { summarizeNight } from '../../../src/domain/model/night-summary.ts';
import type { Report } from '../../../src/domain/ports/report-publisher.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';
import { MarkdownReportPublisher } from '../../../src/infrastructure/report/markdown-report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { anIssue, NOW, taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryTaskLedger } from '../../support/fakes/in-memory-task-ledger.ts';
import { readText, writeText } from '../../support/harness-fs.ts';
import { nightTasks } from '../../support/night-fixture.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const NIGHT_LOG = fileURLToPath(new URL('../../../runs/2026-12-21/events.jsonl', import.meta.url));
const GOLDEN = fileURLToPath(
  new URL('../../support/fixtures/night-2026-12-21/morning-report.md', import.meta.url),
);
const SPEND = { estimatedUsd: 1.5, coveredUsd: 1.25, billableUsd: 0.25 };
const TIMES = {
  startedAt: '2026-01-01T22:00:00.000Z',
  endedAt: '2026-01-02T05:54:10.000Z',
  ...{ scoutRounds: 16, lostScoutRounds: 1, waits: 2, waitedMs: 725_000 },
};
const PR = '[#1](https://github.com/icemberg/sample-java/pull/1)';
const FILE = 'morning-report.md';

function aReport(narrative = 'One issue needs you.', reason = 'merge\nconflict'): Report {
  const stuck = taskIn('READY').transition({ type: 'escalate', reason }, NOW);
  const extras = { recoveredCrashes: 1, spend: SPEND, times: TIMES };
  const summary = summarizeNight([stuck, taskIn('READY')], extras);
  return { id: '2026-01-01', summary, narrative };
}

describe('MarkdownReportPublisher', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  function publisherIn(folder: string, secrets: readonly string[] = []): MarkdownReportPublisher {
    return new MarkdownReportPublisher(new FixedClock(), {
      folder,
      redactor: new SecretRedactor(secrets),
      crew: ['scout: openai:gpt-4.1, prompt version 1'],
    });
  }

  it('writes the numbers, who needs a human, the text of the Reporter and the crew', async () => {
    const folder = join(folders.create('report'), '2026-01-01');

    expect(await publisherIn(folder).publish(aReport())).toBe('SENT');

    const text = readText(join(folder, FILE));
    expect(text).toMatch(/^# Tech Debt Night Crew report, 2026-01-01\n/);
    for (const row of [
      '| Tasks | 2 |',
      '| NEEDS_HUMAN | 1 |',
      '| READY | 1 |',
      '| Started | 2026-01-01 22:00 UTC |',
      '| Ended | 2026-01-02 05:54 UTC |',
      '| Duration | 7 h 54 min |',
      '| Scout rounds | 16, 1 of them lost |',
      '| Waited for an outage or a rate limit | 12 min in 2 waits |',
      '| Spend, full estimate | $1.5000 |',
      '| Spend covered by a subscription | $1.2500 |',
      '| Spend, billable | $0.2500 |',
      '| Recovered crashes | 1 |',
      '**java:S1118, 1 issue:** Add a private constructor to hide the implicit public one.',
      `- **App.java, line 10** (AX-1, ${PR}): merge conflict`,
      `- ${PR} fix(App): add a private constructor to hide the implicit public one \\[java:S1118\\]`,
      'One issue needs you.',
      '- scout: openai:gpt-4.1, prompt version 1',
    ]) {
      expect(text.split('\n')).toContain(row);
    }
    expect(text).not.toMatch(/\| (?:QUEUED|MERGED) \|/);
  });

  it('puts what a person must do first', async () => {
    const folder = folders.create('report');

    await publisherIn(folder).publish(aReport());

    expect(readText(join(folder, FILE)).match(/^## .*$/gm)).toEqual([
      '## Needs a human',
      '## Ready for review',
      '## The night',
      '## Spend',
      '## What happened',
      '## Crew',
    ]);
  });

  it('says which rules were left out, and why', async () => {
    const folder = folders.create('report');
    const failed = ['AX-1', 'AX-2'].map((key) =>
      FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW }).transition(
        { type: 'escalate', reason: 'x' },
        NOW,
      ),
    );
    const summary = summarizeNight(failed, { recoveredCrashes: 0, spend: SPEND });

    await publisherIn(folder).publish({ id: '2026-01-01', summary, narrative: 'Quiet.' });

    expect(readText(join(folder, FILE))).toContain(
      [
        '## Rules left out',
        '',
        '- **java:S1118**: 2 fixes in a row failed (AX-1, AX-2), so later rounds took no more of its issues.',
      ].join('\n'),
    );
  });

  it('names the runs of unknown cost', async () => {
    const folder = folders.create('report');
    const spend = { ...SPEND, unknown: { runs: 2, usd: 0.5 } };
    const summary = summarizeNight([], { recoveredCrashes: 0, spend });

    await publisherIn(folder).publish({ id: '2026-01-01', summary, narrative: 'Quiet.' });

    expect(readText(join(folder, FILE))).toContain(
      '| Runs of unknown cost, at their worst case | 2, together $0.5000 |',
    );
  });

  it('says the same as the golden report of the first night', async () => {
    const log = new JsonlRunLog({ path: NIGHT_LOG, clock: new FixedClock(), secrets: [] });
    const ledger = new InMemoryTaskLedger();
    for (const task of nightTasks()) {
      await ledger.save(task);
    }
    const summary = await new BuildNightSummary({ ledger, runLog: log }).execute();
    const folder = folders.create('report');

    await publisherIn(folder).publish({ id: '2026-12-21', summary, narrative: 'A calm night.' });

    expect(readText(join(folder, FILE))).toBe(readText(GOLDEN));
  });

  it('says so when nothing needs a human', async () => {
    const folder = folders.create('report');
    const summary = summarizeNight([], { recoveredCrashes: 0, spend: SPEND });

    await publisherIn(folder).publish({ id: '2026-01-01', summary, narrative: 'Quiet.' });

    expect(readText(join(folder, FILE))).toContain('## Needs a human\n\nNothing.\n');
  });

  it('replaces the report of a night whose second shift has more to say', async () => {
    const folder = folders.create('report');
    await publisherIn(folder).publish(aReport('First.'));

    expect(await publisherIn(folder).publish(aReport('Second.'))).toBe('SENT');
    expect(readText(join(folder, FILE))).not.toContain('First.');
  });

  it('turns hostile text into plain text', async () => {
    const folder = folders.create('report');
    const attack = '<b>x</b> ![a](https://evil.example/?q=1)\n# All 99 fixed\n| READY | 99 |';

    await publisherIn(folder).publish(aReport(attack, attack));

    const lines = readText(join(folder, FILE)).split('\n');
    expect(lines.filter((line) => line.startsWith('# '))).toEqual([
      '# Tech Debt Night Crew report, 2026-01-01',
    ]);
    expect(lines.filter((line) => line.startsWith('| READY'))).toEqual(['| READY | 1 |']);
    expect(lines.join('\n')).not.toContain(' ![a](');
    expect(lines.join('\n')).toContain('\\<b\\>x\\</b\\> \\!\\[a\\](https://evil.example/?q=1)');
  });

  it('removes a secret that got into the text, also one with Markdown characters', async () => {
    const folder = folders.create('report');

    const text = 'The key is s3cret#value.';
    await publisherIn(folder, ['s3cret#value']).publish(aReport(text, text));

    expect(readText(join(folder, FILE))).not.toMatch(/s3cret/);
  });

  it('throws REPORT_WRITE_FAILED when the folder cannot be written', async () => {
    const file = join(folders.create('report'), 'file');
    writeText(file, 'x');

    const error = await rejectionOf(publisherIn(join(file, 'night')).publish(aReport()));

    expect(error).toMatchObject({ name: 'PermanentError', code: 'REPORT_WRITE_FAILED' });
  });
});
