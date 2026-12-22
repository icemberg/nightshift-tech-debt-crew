import { DESCRIPTION_LIMITS, type FixDescription } from '../model/fix-description.ts';
import type { SonarIssue } from '../model/sonar-issue.ts';
import type { ChangedFile, DiffStats, Hunk } from './fix-limits.ts';
import { codeSpan, inertMarkdown } from './inert-markdown.ts';

export interface PullRequestText {
  readonly title: string;
  readonly body: string;
}

/** The SonarQube project the issue is in. */
export interface SonarProject {
  readonly baseUrl: string;
  readonly projectKey: string;
}

export interface PullRequestFacts {
  readonly issue: SonarIssue;
  /** What the Fixer said about the fix. Without it, the text comes from the issue and the diff alone. */
  readonly description?: FixDescription | undefined;
  /** What the commit of the pull request changed. */
  readonly diff: DiffStats;
  readonly project: SonarProject;
  /** The fix changed what a test expects. Such a fix is refused now, but a night before the rule let some pass. */
  readonly changesExpectedValues?: boolean | undefined;
}

const MAX_PLACES = 10;
const MAX_MESSAGE_CHARS = 400;
const ELLIPSIS = '...';
const CLAUSE_END = /[;:.!?](?:\s|$)/;
const PLAIN_FILE_NAME = /^[\w$-][\w$.-]*$/;

const EXPECTED_VALUES_WARNING =
  '> **Changes expected values: review carefully.** The fix changed what a test expects, not only the code.';
const CHECKS = [
  '## Checks',
  [
    "- The project's tests passed on this commit before it was pushed.",
    "- SonarQube's quality gate on this commit decides whether the fix is ready.",
  ].join('\n'),
  'Opened by the Tech Debt Night Crew. A person should read the change before it is merged.',
];

/**
 * The title and body of the pull request of a fix (ARCHITECTURE.md §8). Code writes all of it: what came
 * from SonarQube or a model is cut and made inert, and every place comes from the real diff.
 */
export function pullRequestText(facts: PullRequestFacts): PullRequestText {
  const { issue, description, diff, changesExpectedValues } = facts;
  const body = [
    ...(changesExpectedValues === true ? [EXPECTED_VALUES_WARNING] : []),
    ...issueSection(facts),
    ...(description === undefined
      ? []
      : ['## Why it matters', inertMarkdown(description.risk, DESCRIPTION_LIMITS.risk)]),
    ...changeSection(description, diff),
    ...CHECKS,
  ];
  return Object.freeze({ title: pullRequestTitle(issue, description), body: body.join('\n\n') });
}

/** `fix(<file>): <change> [<rule>]`, in plain characters only. */
export function pullRequestTitle(
  issue: Pick<SonarIssue, 'component' | 'message' | 'rule'>,
  description: FixDescription | undefined,
): string {
  const clause = description?.change ?? issue.message.split(CLAUSE_END)[0] ?? '';
  const change = lowerFirst(plainChange(clause));
  const rule = issue.rule.replaceAll(/[^\w:.-]/g, '');
  return `fix${scopeOf(issue.component)}: ${change === '' ? 'resolve the issue' : change} [${rule}]`;
}

/** Where SonarQube shows an issue. */
export function sonarIssueUrl({ baseUrl, projectKey }: SonarProject, key: string): string {
  const url = new URL('/project/issues', baseUrl);
  url.search = new URLSearchParams({ id: projectKey, open: key }).toString();
  return url.href;
}

function issueSection({ issue, project }: PullRequestFacts): readonly string[] {
  const { key, rule, type, severity, component, line, message } = issue;
  const facts = [
    `- **Rule:** ${codeSpan(rule)} (${type}, ${severity})`,
    `- **Where:** ${codeSpan(component)}${line === undefined ? '' : `, line ${String(line)}`}`,
    `- **SonarQube:** [${key}](${sonarIssueUrl(project, key)})`,
  ];
  return ['## Issue', inertMarkdown(message, MAX_MESSAGE_CHARS), facts.join('\n')];
}

function changeSection(
  description: FixDescription | undefined,
  diff: DiffStats,
): readonly string[] {
  const { summary, behaviourChange } = description ?? {};
  const places = diff.files.flatMap(placesOf);
  const left = places.length - MAX_PLACES;
  const listed = [
    ...places.slice(0, MAX_PLACES),
    ...(left > 0 ? [`- and ${String(left)} more places`] : []),
  ];
  return [
    '## Change',
    ...(summary === undefined ? [] : [inertMarkdown(summary, DESCRIPTION_LIMITS.summary)]),
    ...(behaviourChange === undefined
      ? []
      : [
          `**Behaviour change:** ${inertMarkdown(behaviourChange, DESCRIPTION_LIMITS.behaviourChange)}`,
        ]),
    ...(listed.length === 0 ? [] : [listed.join('\n')]),
  ];
}

function placesOf({ path, hunks }: ChangedFile): readonly string[] {
  return hunks.length === 0
    ? [`- ${codeSpan(path)}`]
    : hunks.map((hunk) => `- ${codeSpan(`${path}:${linesOf(hunk)}`)}${removalNote(hunk)}`);
}

function linesOf({ newStart, newCount }: Hunk): string {
  const last = newStart + newCount - 1;
  return newCount <= 1 ? String(newStart) : `${String(newStart)}-${String(last)}`;
}

function removalNote({ newCount }: Hunk): string {
  return newCount === 0 ? ' (lines removed)' : '';
}

/** The class of a Java file, or the name of any other; nothing when the name is not a plain one. */
function scopeOf(component: string): string {
  const name = component.split('/').at(-1) ?? '';
  return PLAIN_FILE_NAME.test(name) ? `(${name.replace(/\.java$/, '')})` : '';
}

function plainChange(text: string): string {
  const plain = text
    .replaceAll(/["`<>]/g, '')
    .replaceAll(/(?<=\w)[/:](?=\w)/g, '-')
    .replaceAll(/[^A-Za-z0-9 .,()'_-]+/g, ' ')
    .replaceAll(/ +/g, ' ')
    .trim()
    .replace(/\.$/, '');
  if (plain.length <= DESCRIPTION_LIMITS.change) {
    return plain;
  }
  const cut = plain.slice(0, DESCRIPTION_LIMITS.change - ELLIPSIS.length + 1);
  const words = cut.slice(0, cut.lastIndexOf(' ')).trimEnd();
  return `${words === '' ? cut.slice(0, -1) : words}${ELLIPSIS}`;
}

/** Keeps an abbreviation such as `NPE` as it is. */
function lowerFirst(text: string): string {
  return /^[A-Z](?![A-Z])/.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
}
