import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { summarizeNight } from '../../../src/domain/model/night-summary.ts';
import type { Report } from '../../../src/domain/ports/report-publisher.ts';
import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';
import { MarkdownReportPublisher } from '../../../src/infrastructure/report/markdown-report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW, taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { readText, writeText } from '../../support/harness-fs.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const SPEND = { estimatedUsd: 1.5, coveredUsd: 1.25, billableUsd: 0.25 };
const FILE = 'morning-report.md';

function aReport(narrative = 'One issue needs you.', reason = 'merge\nconflict'): Report {
  const stuck = taskIn('READY').transition({ type: 'escalate', reason }, NOW);
  const summary = summarizeNight([stuck], { recoveredCrashes: 1, spend: SPEND });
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
    expect(text).toMatch(/^# Night Shift report, 2026-01-01\n/);
    for (const row of [
      '| Tasks | 1 |',
      '| NEEDS_HUMAN | 1 |',
      '| READY | 0 |',
      '| Spend, full estimate | $1.5000 |',
      '| Spend covered by a subscription | $1.2500 |',
      '| Spend, billable | $0.2500 |',
      '| Recovered crashes | 1 |',
      '- **AX-1**: merge conflict',
      'One issue needs you.',
      '- scout: openai:gpt-4.1, prompt version 1',
    ]) {
      expect(text.split('\n')).toContain(row);
    }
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
      '# Night Shift report, 2026-01-01',
    ]);
    expect(lines.filter((line) => line.startsWith('| READY'))).toEqual(['| READY | 0 |']);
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
