import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { InMemoryTraceSink } from '@future-agi/omega-core';
import { beforeAll, describe, expect, it } from 'vitest';

import { CrewAgents } from '../../../src/agents/crew-agents.ts';
import { AGENT_NAMES, loadPrompt } from '../../../src/agents/prompts.ts';
import { BuildNightSummary } from '../../../src/application/use-cases/build-night-summary.ts';
import { runCli } from '../../../src/bootstrap/cli.ts';
import { createPlatform } from '../../../src/bootstrap/container.ts';
import { CONFIG_KEYS, loadConfig } from '../../../src/config/schema.ts';
import { NEEDS_HUMAN_LABEL } from '../../../src/domain/policies/handover-note.ts';
import type { TaskStatus } from '../../../src/domain/model/task-status.ts';
import { nightTroubles } from '../../../src/domain/policies/night-troubles.ts';
import { NoGamingPolicy } from '../../../src/domain/policies/no-gaming-policy.ts';
import { MAX_NIGHT_RESUMES } from '../../../src/domain/policies/shift-history.ts';
import { TRANSITION_TABLE } from '../../../src/domain/policies/task-state-machine.ts';
import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { localTimes } from '../../../src/infrastructure/report/local-time.ts';
import { duration, timeRows } from '../../../src/infrastructure/report/night-rows.ts';
import { validConfigEnv } from '../../support/config-env.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryTaskLedger } from '../../support/fakes/in-memory-task-ledger.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { FIRST_NIGHT, nightFixes, nightTasks, SECOND_NIGHT } from '../../support/night-fixture.ts';

// The README says what the code does, so the code checks it.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const README = readText(join(ROOT, 'README.md')).replaceAll('\r\n', '\n');
const NAME = 'Tech Debt Night Crew';
/** The event, and its name, which is not the name of this project. */
const BANNED = /hackathon|wemakedevs|\bnight\s+shift\b/i;
const DEMO = 'https://youtu.be/maqDG9LghlM';
const THUMBNAIL = 'https://img.youtube.com/vi/maqDG9LghlM/maxresdefault.jpg';
const FIRST_CUT = 'https://youtu.be/qJxP3sBOjnk';
/** The time zone of the machine both nights ran on. */
const NIGHT_ZONE = 'Asia/Kolkata';

/** The text from a heading, or from the summary of a folded part, to the next one. */
function sectionOf(title: string): string {
  const lines = README.split('\n');
  const start = lines.findIndex((line) => /^(?:#+ |<summary>)/.test(line) && line.includes(title));
  expect(start, title).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^(?:#+ |<summary>)/.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}

/** The cells of each row of the first table in a section, without its head. */
function tableIn(title: string): readonly (readonly string[])[] {
  const rows = sectionOf(title)
    .split('\n')
    .filter((line) => line.startsWith('|'));
  return rows.slice(2).map((row) =>
    row
      .slice(1, -1)
      .split(' | ')
      .map((cell) => cell.trim()),
  );
}

const codeIn = (cell = ''): readonly string[] =>
  [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

const slugOf = (heading: string): string =>
  heading
    .toLowerCase()
    .replaceAll(/[^\w\s-]/g, '')
    .trim()
    .replaceAll(/\s/g, '-');

function linksIn(text: string): readonly string[] {
  const markdown = [...text.matchAll(/\]\(([^)\s]+)\)/g)];
  const html = [...text.matchAll(/(?:href|src|srcset)="([^"]+)"/g)];
  return [...markdown, ...html].map((match) => match[1] ?? '');
}

/** What the comments of .env.example call the default of each variable; undefined when they name none. */
function documentedDefaults(): ReadonlyMap<string, string | undefined> {
  const defaults = new Map<string, string | undefined>();
  let comments: string[] = [];
  for (const line of readText(join(ROOT, '.env.example')).split(/\r?\n/)) {
    if (line.startsWith('#')) {
      comments.push(line.slice(1).trim());
    } else if (line.includes('=')) {
      const value = /Default: (\S+?)\.?(?:\s|$)/.exec(comments.join(' '))?.[1];
      defaults.set(line.slice(0, line.indexOf('=')), value);
      comments = [];
    }
  }
  return defaults;
}

/** A real night as its log and its ledger tell it. */
async function realNight(night: string) {
  const path = join(ROOT, 'runs', night, 'events.jsonl');
  const runLog = new JsonlRunLog({ path, clock: new FixedClock(), secrets: [] });
  const tasks = nightTasks(night);
  const ledger = new InMemoryTaskLedger();
  for (const task of tasks) {
    await ledger.save(task);
  }
  const summary = await new BuildNightSummary({ ledger, runLog }).execute();
  const events = await runLog.readAll();
  return { night, tasks, events, summary, troubles: nightTroubles(tasks, events) };
}

type RealNight = Awaited<ReturnType<typeof realNight>>;

/** The cells of the README's table for one night, or for several together. */
function cellsOf(nights: readonly RealNight[]): Readonly<Record<string, string>> {
  const sum = (part: (night: RealNight) => number): number =>
    nights.reduce((total, night) => total + part(night), 0);
  const span = ({ from, to }: { from: string; to: string }): number =>
    Date.parse(to) - Date.parse(from);
  const rounds = sum(({ summary }) => summary.times?.scoutRounds ?? 0);
  const lost = sum(({ summary }) => summary.times?.lostScoutRounds ?? 0);
  const outages = nights.flatMap(({ troubles }) => troubles.outages);
  const down = outages.reduce((total, outage) => total + span(outage), 0);
  const count = (status: TaskStatus): string =>
    String(sum(({ summary }) => new Map(Object.entries(summary.countsByStatus)).get(status) ?? 0));
  const dollars = (usd: number): string => `$${usd.toFixed(2)}`;
  return {
    'Ran unattended': duration(
      sum(({ summary }) =>
        summary.times === undefined
          ? 0
          : span({ from: summary.times.startedAt, to: summary.times.endedAt }),
      ),
    ),
    'Scout rounds': lost === 0 ? String(rounds) : `${String(rounds)}, ${String(lost)} of them lost`,
    'Outages waited out':
      outages.length === 0 ? 'none' : `${String(outages.length)}, ${duration(down)}`,
    'Issues taken': String(sum(({ summary }) => summary.totalTasks)),
    'Ready, tests and quality gate passed': count('READY'),
    'Handed to a human': count('NEEDS_HUMAN'),
    Merged: count('MERGED'),
    'Billable cost': dollars(sum(({ summary }) => summary.spend.billableUsd)),
    'Cost covered by a Tirion subscription': dollars(
      sum(({ summary }) => summary.spend.coveredUsd),
    ),
  };
}

describe('README.md', () => {
  it('stands alone as a project under its own name, within 400 lines', () => {
    expect(README).not.toMatch(BANNED);
    expect(README).toContain(`alt="${NAME}: `);
    expect(README.trimEnd().split('\n').length).toBeLessThanOrEqual(400);
  });

  it.each(['banner-light.svg', 'banner-dark.svg'])('shows the same name in %s', (file) => {
    const banner = readText(join(ROOT, 'docs', 'assets', file));

    expect(banner).not.toMatch(BANNED);
    expect(banner).toContain(`aria-label="${NAME}: `);
    expect(banner).toContain(`>${NAME}</text>`);
  });

  it('links to the demo video, by name and by picture, and to its first cut, and has no placeholder left', () => {
    const videos = linksIn(README).filter((link) => /youtu/i.test(link));

    expect(README).toContain(`[Watch the demo](${DEMO})`);
    expect(README).toContain(`[![Watch the demo](${THUMBNAIL})](${DEMO})`);
    expect(README).toContain(`[First cut of the demo, night one only](${FIRST_CUT})`);
    expect(new Set(videos)).toEqual(new Set([DEMO, THUMBNAIL, FIRST_CUT]));
    expect(README).not.toMatch(/\b(?:DEMO_VIDEO_URL|TODO|TBD|FIXME|XXX)\b/);
  });

  it('claims no more about a compromised model than its tests show', () => {
    const row = tableIn('What it survives').find(([what]) => what?.includes('compromised'));

    expect(row?.[1]).toBe('The code still holds the limits its tests cover');
    expect(sectionOf('Known limits')).toMatch(/^- .*report files that the code under test could/m);
  });

  it('says what the sandbox can write, and when resume gives up', () => {
    const plain = (title: string): string => sectionOf(title).replaceAll(/\s+/g, ' ');

    expect(plain('The security model')).toContain(
      'write the test reports to a temporary folder. Nothing else of your machine is there.',
    );
    expect(plain('Stopping, resuming')).toContain(
      `gives up after ${String(MAX_NIGHT_RESUMES)} resumes in one night`,
    );
  });

  it('names the project the same way where the crew or another file writes it for a person', () => {
    const firstLine = (file: string): string => readText(join(ROOT, file)).split(/\r?\n/)[0] ?? '';

    expect(firstLine('docs/ARCHITECTURE.md')).toBe(`# Architecture: ${NAME}`);
    expect(firstLine('.env.example')).toContain(`# ${NAME} configuration`);
    expect(NEEDS_HUMAN_LABEL.description).toBe(`The ${NAME} handed this to a person`);
  });

  it('links only to files and headings that exist', () => {
    const headings = [...README.matchAll(/^#+ (.+)$/gm)].map((match) => `#${slugOf(match[1]!)}`);
    const local = linksIn(README).filter((link) => !link.startsWith('https://'));

    expect(local.length).toBeGreaterThan(15);
    const broken = local.filter((link) =>
      link.startsWith('#') ? !headings.includes(link) : !fileExists(join(ROOT, link)),
    );
    expect(broken).toEqual([]);
  });

  it('has the six diagrams, each with a line that explains it', () => {
    const blocks = README.split('```mermaid\n').slice(1);

    expect(blocks.map((block) => block.split(/\s/)[0])).toEqual([
      'flowchart',
      'sequenceDiagram',
      'stateDiagram-v2',
      'flowchart',
      'flowchart',
      'flowchart',
    ]);
    for (const before of README.split('```mermaid\n').slice(0, -1)) {
      expect(before.trimEnd().split('\n').at(-1)).toMatch(/^[^#|].+\.$/);
    }
  });

  it('draws exactly the transitions of TaskStateMachine', () => {
    const drawn = [...README.matchAll(/^ +(\w+) --> (\w+): (\w+)$/gm)].map(
      ([, from = '', to = '', event = '']) => `${from} ${event} ${to}`,
    );

    expect(drawn.toSorted(compareCodeUnits)).toEqual(
      TRANSITION_TABLE.map(({ from, event, to }) => `${from} ${event} ${to}`).toSorted(
        compareCodeUnits,
      ),
    );
  });

  it('gives each agent its real tools, its setting and its prompt version', () => {
    const agents = new Map(
      AGENT_NAMES.map((name) => [name, { prompt: loadPrompt(name), model: 'openai:gpt-4.1' }]),
    );
    const crew = new CrewAgents({
      agents,
      providers: [],
      tools: [],
      trace: new InMemoryTraceSink(),
    });

    const rows = tableIn('The crew');

    expect(rows.map(([name = '']) => name.replaceAll('*', '').toLowerCase())).toEqual(AGENT_NAMES);
    for (const [index, name] of AGENT_NAMES.entries()) {
      const cells = rows.at(index) ?? [];
      expect(cells).toHaveLength(7);
      expect(codeIn(cells[3])).toEqual(crew.spec(name).tools);
      expect(cells[6]).toContain(`\`${name.toUpperCase()}_MODEL\``);
      expect(cells[6]).toContain(`prompt version ${loadPrompt(name).version}`);
    }
  });

  it('lists every setting with its default, as .env.example and the code have it', () => {
    const rows = tableIn('Every setting');
    const defaults = documentedDefaults();
    const config = new Map<string, unknown>(
      Object.entries(
        loadConfig(validConfigEnv({ TEST_SANDBOX: undefined, MAVEN_REPO_LOCAL: resolve('m2') })),
      ),
    );

    expect(rows.map(([name]) => codeIn(name)[0])).toEqual(CONFIG_KEYS);
    for (const [name, value = ''] of rows) {
      const key = codeIn(name)[0] ?? '';
      const documented = defaults.get(key);
      if (documented === undefined) {
        expect([key, value]).toEqual([key, expect.stringMatching(/^(?:required|optional|with )/)]);
        continue;
      }
      expect([key, value.replaceAll('`', '')]).toEqual([key, documented]);
      const actual = config.get(key);
      const shown = Array.isArray(actual) ? actual.join(',') || 'none' : String(actual);
      const isFolder = key === 'RUNS_DIR' || key === 'STATE_DIR';
      expect([key, shown]).toEqual([key, isFolder ? resolve(ROOT, documented) : documented]);
    }
  });

  it('lists the commands the program knows, and no other', async () => {
    const { text } = await runCli([], {}, createPlatform({}));
    const known = [...text.matchAll(/^ {2}([a-z][a-z-]*)/gm)].map((match) => match[1]);

    const listed = tableIn('Commands').map(([command]) => codeIn(command)[0]?.split(' ')[0]);

    expect(new Set(listed)).toEqual(new Set(known));
  });

  it('names a test for everything it says the crew survives', () => {
    const rows = tableIn('What it survives');

    expect(rows.length).toBeGreaterThan(7);
    for (const row of rows) {
      expect(linksIn(row.at(-1) ?? '')).toEqual([expect.stringMatching(/^tests\/.+\.test\.ts$/)]);
    }
  });

  describe('two real nights', () => {
    let one: RealNight;
    let two: RealNight;

    beforeAll(async () => {
      [one, two] = await Promise.all([realNight(FIRST_NIGHT), realNight(SECOND_NIGHT)]);
    });

    it('has the numbers of their logs and their ledgers, each night and both together', () => {
      const columns = [cellsOf([one]), cellsOf([two]), cellsOf([one, two])];
      const rows = tableIn('Two real nights');

      expect(sectionOf('Two real nights')).toContain(
        `| Result | Night one (${FIRST_NIGHT}) | Night two (${SECOND_NIGHT}, the current version) | Both |`,
      );
      expect(Object.fromEntries(rows.map(([label = '', ...cells]) => [label, cells]))).toEqual(
        Object.fromEntries(
          Object.keys(columns[0] ?? {}).map((label) => [
            label,
            columns.map((cells) => new Map(Object.entries(cells)).get(label)),
          ]),
        ),
      );
      // The same rows as the report of each night.
      for (const night of [one, two]) {
        const times = new Map(timeRows(night.summary));
        expect(cellsOf([night])['Ran unattended']).toBe(times.get('Duration'));
        expect(cellsOf([night])['Scout rounds']).toBe(times.get('Scout rounds'));
      }
    });

    it('sums both nights up at the top', () => {
      const both = cellsOf([one, two]);
      const [top = ''] = README.split('\n## ');

      expect(top).toContain(
        `> **Two real nights:** ${both['Ran unattended'] ?? '?'} alone, ${both['Issues taken'] ?? '?'} issues, ${both['Ready, tests and quality gate passed'] ?? '?'} pull requests ready for review, ${both['Billable cost'] ?? '?'} billed.`,
      );
    });

    it('says in at most five lines what changed, and only what the logs show', () => {
      const lines = sectionOf('What changed between the nights')
        .split('\n')
        .filter((line) => line.startsWith('- '));
      const text = lines.join('\n');
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length).toBeLessThanOrEqual(5);

      // An outage waited out, where a network failure had cost a Scout round.
      const [outage] = two.troubles.outages;
      const seconds = Math.floor(
        (Date.parse(outage?.to ?? '') - Date.parse(outage?.from ?? '')) / 1_000,
      );
      expect(two.troubles.outages).toHaveLength(1);
      expect(outage?.services).toEqual(['internet']);
      expect(two.events.filter(({ event }) => event === 'shift.continued')).toHaveLength(1);
      expect(two.troubles.failedAttempts).toEqual([]);
      expect(two.tasks.every(({ attempts }) => attempts.length === 1)).toBe(true);
      expect([one.troubles.lostRounds.length, two.troubles.lostRounds.length]).toEqual([1, 0]);
      expect(text).toContain(
        `- A ${String(seconds)}-second internet outage was waited out with no attempt lost`,
      );

      // Pull requests that explain themselves.
      const described = two.tasks.filter(
        ({ attempts }) => attempts.at(-1)?.description !== undefined,
      );
      expect(described).toHaveLength(two.tasks.length);
      expect(text).toContain(`the Fixer described all ${String(described.length)} fixes`);

      // The page and the message, by themselves at the end of the shift.
      const page = readText(join(ROOT, 'runs', SECOND_NIGHT, 'morning-report.html'));
      const times = localTimes(NIGHT_ZONE);
      for (const name of ['report.discord_sent', 'report.published']) {
        const at = two.events.find(({ event }) => event === name)?.ts ?? '';
        expect([name, times.clock(at)]).toEqual([name, '06:00']);
      }
      expect(page).not.toContain('Built afterwards');
      expect(text).toContain('came by themselves at 06:00');

      // Today's checks flag nothing of night two, and refused nothing in it.
      expect(page).not.toMatch(/Look closely|could not be checked/);
      expect(two.events.filter(({ event }) => /^fix\.(?:rejected|refused)$/.test(event))).toEqual(
        [],
      );
      expect(text).toContain('now refused, and night two');

      // Not a like-for-like comparison: night two had none of the rule that went to a human.
      const handedOver = new Set(
        one.tasks.filter(({ status }) => status === 'NEEDS_HUMAN').map(({ issue }) => issue.rule),
      );
      expect([...handedOver]).toEqual(['java:S9363']);
      expect(two.tasks.some(({ issue }) => handedOver.has(issue.rule))).toBe(false);
      expect(text).toContain('took no `java:S9363`');
      expect(text).toContain('like-for-like');
    });

    it('names two real nights among its limits, and what served the models on both', () => {
      expect(sectionOf('Known limits')).toContain(
        '- It has run two real nights, the second on the current version.',
      );
      expect(README).not.toContain('one real night');
      expect(sectionOf('Built with')).toContain('served the models of the agents on both nights');
      for (const { events } of [one, two]) {
        const spent = events.filter(({ event }) => event === 'spend.recorded');
        expect(spent.some(({ data }) => String(data.model).startsWith('aicredits:'))).toBe(true);
      }
    });

    it('says how many pull requests changed an expected value', () => {
      const policy = new NoGamingPolicy();
      const fixes = nightFixes();
      const changed = nightTasks().filter(({ key, issue }) => {
        const diff = fixes.get(key);
        const context = { issuePath: issue.component, testFileTexts: new Map<string, string>() };
        const found = diff === undefined ? [] : policy.check(diff, context);
        return found.some(({ rule }) => rule === 'ASSERTION_VALUE_CHANGED');
      });

      expect(changed).toHaveLength(3);
      expect(sectionOf('Two real nights').replaceAll(/\s+/g, ' ')).toContain(
        `Three of the ${String(fixes.size)} pull requests changed an expected value in a test`,
      );
    });

    it('shows the page of night two as a picture that leads to it, and links the page of night one', () => {
      const section = sectionOf('Two real nights');
      const picture = 'docs/assets/morning-report.png';
      const pages = [FIRST_NIGHT, SECOND_NIGHT].map((night) => `runs/${night}/morning-report.html`);

      expect(section).toContain(`](${picture})](${pages[1] ?? ''})`);
      expect(section).toMatch(/\[!\[[^\]]{20,}\]\(docs\/assets\/morning-report\.png\)\]/);
      expect(linksIn(section)).toEqual(expect.arrayContaining([picture, ...pages]));
      for (const file of [picture, ...pages]) {
        expect(fileExists(join(ROOT, file))).toBe(true);
      }
    });

    it('says how to get the page and the message of a night, and no longer that they are missing', () => {
      const commands = tableIn('Commands').map(([command]) => codeIn(command)[0]);
      const settings = new Map(tableIn('Every setting').map((cells) => [cells[0], cells[2]]));

      expect(commands).toContain('report YYYY-MM-DD --html');
      expect(commands).toContain('report YYYY-MM-DD --discord');
      expect(settings.get('`DISCORD_WEBHOOK_URL`')).toContain('one message per night');
      expect(sectionOf('Known limits')).not.toMatch(
        /HTML|not built yet.*Discord|Discord.*not built/,
      );
    });

    it('names the model that every agent used on both nights', () => {
      const report = readText(join(ROOT, 'runs', FIRST_NIGHT, 'morning-report.md'));
      const first = [...report.matchAll(/^- (?:scout|fixer|verifier|reporter): (\S+),/gm)];
      const crew = two.events.findLast(({ event }) => event === 'report.published')?.data.crew;
      const second = (Array.isArray(crew) ? crew : []).map((line) =>
        /^\w+: (\S+),/.exec(String(line)),
      );

      expect([first.length, second.length]).toEqual([4, 4]);
      for (const [, model = ''] of [...first, ...second.map((match) => match ?? [])]) {
        expect(sectionOf('The crew')).toContain(`On both nights all four ran on \`${model}\``);
      }
    });
  });
});
