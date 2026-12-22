import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { InMemoryTraceSink } from '@future-agi/omega-core';
import { describe, expect, it } from 'vitest';

import { CrewAgents } from '../../../src/agents/crew-agents.ts';
import { AGENT_NAMES, loadPrompt } from '../../../src/agents/prompts.ts';
import { BuildNightSummary } from '../../../src/application/use-cases/build-night-summary.ts';
import { runCli } from '../../../src/bootstrap/cli.ts';
import { createPlatform } from '../../../src/bootstrap/container.ts';
import { CONFIG_KEYS, loadConfig } from '../../../src/config/schema.ts';
import { NEEDS_HUMAN_LABEL } from '../../../src/domain/policies/handover-note.ts';
import { NoGamingPolicy } from '../../../src/domain/policies/no-gaming-policy.ts';
import { MAX_NIGHT_RESUMES } from '../../../src/domain/policies/shift-history.ts';
import { TRANSITION_TABLE } from '../../../src/domain/policies/task-state-machine.ts';
import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';
import { JsonlRunLog } from '../../../src/infrastructure/logging/jsonl-run-log.ts';
import { timeRows } from '../../../src/infrastructure/report/night-rows.ts';
import { validConfigEnv } from '../../support/config-env.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryTaskLedger } from '../../support/fakes/in-memory-task-ledger.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { nightFixes, nightTasks } from '../../support/night-fixture.ts';

// The README says what the code does, so the code checks it.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const README = readText(join(ROOT, 'README.md')).replaceAll('\r\n', '\n');
const NIGHT = join(ROOT, 'runs', '2026-12-21');
const NAME = 'Tech Debt Night Crew';
/** The event, and its name, which is not the name of this project. */
const BANNED = /hackathon|wemakedevs|\bnight\s+shift\b/i;
const DEMO = 'https://youtu.be/qJxP3sBOjnk';
const THUMBNAIL = 'https://img.youtube.com/vi/qJxP3sBOjnk/maxresdefault.jpg';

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

async function nightSummary() {
  const path = join(NIGHT, 'events.jsonl');
  const runLog = new JsonlRunLog({ path, clock: new FixedClock(), secrets: [] });
  const ledger = new InMemoryTaskLedger();
  for (const task of nightTasks()) {
    await ledger.save(task);
  }
  return new BuildNightSummary({ ledger, runLog }).execute();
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

  it('links to the demo video, by name and by picture, and has no placeholder left', () => {
    const videos = linksIn(README).filter((link) => /youtu/i.test(link));

    expect(README).toContain(`[Watch the demo](${DEMO})`);
    expect(README).toContain(`[![Watch the 3-minute demo](${THUMBNAIL})](${DEMO})`);
    expect(new Set(videos)).toEqual(new Set([DEMO, THUMBNAIL]));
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

  describe('the first night', () => {
    it('has the numbers of its log and its ledger', async () => {
      const summary = await nightSummary();
      const { countsByStatus, spend } = summary;
      const times = new Map(timeRows(summary));

      expect(Object.fromEntries(tableIn('The first night'))).toEqual({
        'Ran unattended': times.get('Duration'),
        'Scout rounds': times.get('Scout rounds'),
        'Issues taken': String(summary.totalTasks),
        'Ready, tests and quality gate passed': String(countsByStatus.READY),
        'Handed to a human': String(countsByStatus.NEEDS_HUMAN),
        Merged: String(countsByStatus.MERGED),
        'Billable cost': `$${spend.billableUsd.toFixed(2)}`,
        'Cost covered by a Tirion subscription': `$${spend.coveredUsd.toFixed(2)}`,
      });
      const [top = ''] = README.split('\n## ');
      expect(top).toContain(times.get('Duration') ?? '?');
      expect(top).toContain(`${String(summary.totalTasks)} issues`);
      expect(top).toContain(`${String(countsByStatus.READY)} pull requests`);
      expect(top).toContain(`$${spend.billableUsd.toFixed(2)}`);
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
      expect(sectionOf('The first night').replaceAll(/\s+/g, ' ')).toContain(
        `Three of the ${String(fixes.size)} pull requests changed an expected value in a test`,
      );
    });

    it('shows its page as a picture that leads to the page itself', () => {
      const section = sectionOf('The first night');
      const picture = 'docs/assets/morning-report.png';
      const page = 'runs/2026-12-21/morning-report.html';

      expect(section).toMatch(/\[!\[[^\]]{20,}\]\(docs\/assets\/morning-report\.png\)\]\(runs\//);
      expect(linksIn(section)).toEqual(expect.arrayContaining([picture, page]));
      expect(fileExists(join(ROOT, picture))).toBe(true);
      expect(fileExists(join(ROOT, page))).toBe(true);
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

    it('names the model that every agent used', () => {
      const report = readText(join(NIGHT, 'morning-report.md'));
      const models = [...report.matchAll(/^- (?:scout|fixer|verifier|reporter): (\S+),/gm)];

      expect(models).toHaveLength(4);
      for (const [, model = ''] of models) {
        expect(sectionOf('The crew')).toContain(`\`${model}\``);
      }
    });
  });
});
