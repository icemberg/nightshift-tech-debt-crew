import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { nightTroubles } from '../../../src/domain/policies/night-troubles.ts';
import type { Report } from '../../../src/domain/ports/report-publisher.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { SecretRedactor } from '../../../src/infrastructure/logging/secret-redactor.ts';
import { HtmlReportPublisher } from '../../../src/infrastructure/report/html-report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { anIssue, NOW, taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { readText, writeText } from '../../support/harness-fs.ts';
import { firstNight, PROJECT, reportOf, TIME_ZONE } from '../../support/report.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const NIGHT_LOG = fileURLToPath(new URL('../../../runs/2026-12-21/events.jsonl', import.meta.url));
const FILE = 'morning-report.html';
const PULL_REQUEST = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const SONAR_ISSUE = /^https:\/\/sonarcloud\.io\/project\/issues\?id=[\w-]+&amp;open=[\w-]+$/;

const at = (minute: number): string => new Date(NOW.getTime() + minute * 60_000).toISOString();

/** What a browser shows, without the style sheet. */
function textOf(page: string): string {
  return page
    .replace(/<style>[^<]*<\/style>/, '')
    .replaceAll(/<[^>]*>/g, ' ')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll(/\s+/g, ' ');
}

const linksIn = (page: string): readonly string[] =>
  [...page.matchAll(/href="([^"]*)"/g)].map((match) => match[1] ?? '');

describe('HtmlReportPublisher', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  function publisherIn(folder: string, secrets: readonly string[] = [], timeZone = TIME_ZONE) {
    const redactor = new SecretRedactor(secrets);
    const options = { folder, redactor, timeZone, project: PROJECT };
    return new HtmlReportPublisher(new FixedClock(), options);
  }

  async function pageOf(report: Report, secrets: readonly string[] = []): Promise<string> {
    const folder = folders.create('report');
    await publisherIn(folder, secrets).publish(report);
    return readText(join(folder, FILE));
  }

  async function firstNightReport(): Promise<Report> {
    const log = new JsonlRunLog({ path: NIGHT_LOG, clock: new FixedClock(), secrets: [] });
    return (await firstNight(log)).rebuild('2026-12-21');
  }

  describe('for the first night', () => {
    it('is the page in runs/2026-12-21, also once its message went to Discord', async () => {
      const golden = readText(
        fileURLToPath(new URL(`../../../runs/2026-12-21/${FILE}`, import.meta.url)),
      );
      const events = await new JsonlRunLog({
        ...{ path: NIGHT_LOG, clock: new FixedClock(), secrets: [] },
      }).readAll();
      const later = ['report.discord_sending', 'report.discord_sent'].map((event) => ({
        ...{ ts: '2026-12-23T04:00:00.000Z', level: 'info' as const, event, data: {} },
      }));
      const log = {
        readAll: () => Promise.resolve([...events, ...later]),
        append: () => Promise.reject(new Error('a rebuild writes no log')),
      };

      expect(await pageOf(await firstNightReport())).toBe(golden);
      expect(await pageOf(await (await firstNight(log)).rebuild('2026-12-21'))).toBe(golden);
    });

    it('shows the parts in the order in which a person needs them', async () => {
      const page = await pageOf(await firstNightReport());

      expect([...page.matchAll(/<h[12]>([^<]*)</g)].map((match) => match[1])).toEqual([
        '5 issues need your decision, 3 pull requests a careful look',
        'Needs you',
        'The night in numbers',
        'What went wrong',
        'Timeline',
        'Ready for review, 40',
        'In the Reporter&#39;s words',
      ]);
    });

    it('has its numbers, its troubles and its times', async () => {
      const text = textOf(await pageOf(await firstNightReport()));

      for (const part of [
        '22:05 to 06:00 IST, UTC+05:30',
        'java:S9363, 5 issues',
        'DayTest.java, line 398',
        '3 pull requests to review carefully',
        '#8 fix(MinuteTest): change this invalid time zone ID [java:S9363] changes expected values',
        'Unattended 7 h 54 min',
        'Issues taken 45',
        'Ready for review 40',
        'Needs a human 5',
        'Merged 0',
        'Billable cost $0.07',
        'Covered cost $5.09',
        '1 of 16 Scout rounds was lost: 22:35 IST, the network failed (ENOTFOUND).',
        '5 fix attempts failed: DayTest, MillisecondTest, MinuteTest, WeekTest, YearTest.',
        'MinuteTest, ready #8, review carefully',
        'DayTest, needs you',
        'Scout round lost, 22:35',
        "Built afterwards from that night's log and ledger",
        'aicredits:anthropic/claude-haiku-5.5',
      ]) {
        expect(text).toContain(part);
      }
      // Only the text of a model still names moments in UTC, and those are about the tests it read.
      expect(text).not.toMatch(/17:05|16:35|00:30/);
    });

    it('draws one bar with a label for each issue, and the hours of the local time', async () => {
      const page = await pageOf(await firstNightReport());
      const [svg = ''] = /<svg[\s\S]*<\/svg>/.exec(page) ?? [];

      expect(svg.match(/class="bar /g)).toHaveLength(45);
      expect(svg.match(/<circle /g)).toHaveLength(16);
      expect([...svg.matchAll(/class="hour"[^>]*>([^<]*)</g)].map((match) => match[1])).toEqual([
        ...['23:00', '00:00', '01:00', '02:00', '03:00', '04:00', '05:00'],
      ]);
    });

    it('links to every pull request and hand-over, and to nothing else', async () => {
      const links = linksIn(await pageOf(await firstNightReport()));

      expect(new Set(links).size).toBe(45);
      expect(links.filter((link) => !PULL_REQUEST.test(link) && !SONAR_ISSUE.test(link))).toEqual(
        [],
      );
    });
  });

  describe('safety', () => {
    const ATTACKS = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '"><a href="https://evil.example">x</a>',
      "' onmouseover='alert(1)",
      '[click](https://evil.example) https://evil.example @everyone',
      '</style></svg></title><b>',
      'x'.repeat(5_000),
    ];

    function hostileReport(attack: string): Report {
      const issue = anIssue({ message: attack, component: `src/${attack}`, rule: attack });
      const queued = FixTask.queue(issue, { maxAttempts: 2, now: NOW });
      const stuck = queued.transition({ type: 'escalate', reason: attack }, NOW);
      const flagged = [{ key: 'AX-2', title: attack, pullRequestUrl: attack, reasons: [attack] }];
      const span = { from: at(0), to: at(5) };
      return reportOf([stuck], {
        narrative: attack,
        crew: [attack],
        reviews: { flagged, unchecked: 0 },
        troubles: {
          ...nightTroubles([], []),
          lostRounds: [{ at: at(0), why: attack }],
          failedAttempts: [{ key: 'AX-1', name: attack }],
          outages: [{ ...span, services: [attack] }],
        },
        timeline: {
          ...{ from: at(0), to: at(60), rounds: [], restarts: [], notStarted: 0 },
          outages: [{ ...span, services: [attack] }],
          issues: [
            { ...span, key: 'AX-1', name: attack, status: 'NEEDS_HUMAN', pullRequest: undefined },
          ],
        },
      });
    }

    it.each(ATTACKS)('keeps %.40s as dead text', async (attack) => {
      const page = await pageOf(hostileReport(attack));

      const tags = [...page.matchAll(/<\/?([a-z0-9!]+)/gi)].map((match) => match[1]);
      const plain = await pageOf(hostileReport('plain'));
      expect(tags).toEqual([...plain.matchAll(/<\/?([a-z0-9!]+)/gi)].map((match) => match[1]));
      expect(page).not.toMatch(/<[^>]*\son\w+=/i);
      expect(linksIn(page).filter((link) => !SONAR_ISSUE.test(link))).toEqual([]);
      expect(page.length).toBeLessThan(40_000);
    });

    it('forbids scripts and everything from outside, and allows exactly its own style', async () => {
      const page = await pageOf(await firstNightReport());
      const [, style = ''] = /<style>([^<]*)<\/style>/.exec(page) ?? [];
      const hash = createHash('sha256').update(style).digest('base64');

      expect(page).toContain(
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">`,
      );
      expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<style>'));
      expect(page).not.toMatch(/<(?:script|img|iframe|object|embed|link|base)\b|\sstyle=|@import/i);
      expect(style).not.toMatch(/url\(/);
      expect(style).toContain('prefers-color-scheme: dark');
      expect(page).toContain('name="viewport"');
    });

    it('removes a secret that got into the text, also one with HTML characters', async () => {
      const page = await pageOf(hostileReport('The key is s3cret<&value.'), ['s3cret<&value']);

      expect(page).not.toMatch(/s3cret/);
    });
  });

  describe('what it says', () => {
    it('is one line when nothing went wrong, and nothing needs a person', async () => {
      const text = textOf(await pageOf(reportOf([taskIn('READY')])));

      expect(text).toContain('Nothing needs a decision, 1 pull request is ready for review');
      expect(text).toContain('Needs you Nothing.');
      expect(text).toContain('What went wrong Nothing went wrong.');
      expect(text).toContain('Quiet.');
    });

    it('is honest about a night without a shift', async () => {
      const text = textOf(await pageOf(reportOf([])));

      expect(text).toContain('A quiet night: nothing needs you');
      expect(text).toContain('Ready for review, 0 Nothing.');
      expect(text).toContain('No shift ran, so there is no timeline.');
    });

    it('names each kind of trouble', async () => {
      const troubles = {
        lostRounds: [
          { at: at(0), why: 'it was cut short' },
          { at: at(30), why: 'a request timed out' },
        ],
        outages: [
          { from: at(1), to: at(13), services: ['internet'] },
          { from: at(20), to: at(21), services: [] },
        ],
        rateLimits: [{ service: 'sonar', waits: 2, waitedMs: 90_000 }],
        failedAttempts: [
          { key: 'AX-1', name: 'App' },
          { key: 'AX-1', name: 'App' },
        ],
        restarts: [at(40)],
        unfinished: [{ key: 'AX-3', name: 'Other' }],
        isBreakerOpen: true,
      };
      const times = {
        ...{ startedAt: at(0), endedAt: at(60), scoutRounds: 5, lostScoutRounds: 2 },
        ...{ waits: 0, waitedMs: 0 },
      };
      const extras = { recoveredCrashes: 1, spend: reportOf([]).summary.spend, times };

      const text = textOf(await pageOf(reportOf([], { troubles }, extras)));

      for (const line of [
        '2 of 5 Scout rounds were lost: 03:30 IST, it was cut short; 04:00 IST, a request timed out.',
        '2 outages, together 13 min: 03:31 IST for 12 min (internet); 03:50 IST for 1 min.',
        '2 waits for a rate limit, together 1 min: sonar 1 min.',
        '2 fix attempts failed: App (2 times).',
        'The crew restarted once: 04:10 IST.',
        '1 issue could not be finished, for reasons that say nothing about it: Other.',
        'The night ended early: too many steps failed in a row for reasons outside the crew.',
      ]) {
        expect(text).toContain(line);
      }
    });

    it('names the pull requests it could not check, and statuses that have no number of their own', async () => {
      const reviews = { flagged: [], unchecked: 2 };
      const page = await pageOf(reportOf([taskIn('FIXED'), taskIn('SKIPPED')], { reviews }));

      expect(textOf(page)).toContain('2 pull requests could not be checked for weakened tests.');
      expect(textOf(page)).toContain('Also: 1 FIXED, 1 SKIPPED.');
    });

    it('shades an outage on the timeline and marks a restart, each with a label', async () => {
      const timeline = {
        ...{ from: at(0), to: at(60), rounds: [], issues: [], notStarted: 2 },
        outages: [{ from: at(15), to: at(30), services: ['internet'] }],
        restarts: [at(45)],
      };
      const page = await pageOf(reportOf([], { timeline }));

      expect(page).toContain('<rect class="shade" x="25.00%"');
      expect(textOf(page)).toContain('Outage, 15 min (internet)');
      expect(textOf(page)).toContain('Restart, 04:15');
      expect(textOf(page)).toContain('2 issues were queued, but nobody began them.');
    });
  });

  it('writes the same page once, and a changed one again', async () => {
    const folder = folders.create('report');
    const report = reportOf([]);

    expect(await publisherIn(folder).publish(report)).toBe('SENT');
    expect(await publisherIn(folder).publish(report)).toBe('ALREADY_SENT');
    expect(await publisherIn(folder).publish({ ...report, narrative: 'More.' })).toBe('SENT');
  });

  it('throws REPORT_WRITE_FAILED when the folder cannot be written', async () => {
    const file = join(folders.create('report'), 'file');
    writeText(file, 'x');

    expect(await rejectionOf(publisherIn(join(file, 'night')).publish(reportOf([])))).toMatchObject(
      { name: 'PermanentError', code: 'REPORT_WRITE_FAILED' },
    );
  });
});
