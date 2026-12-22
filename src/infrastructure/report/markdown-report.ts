import {
  handOverGroups,
  type HandOverGroup,
  type NeedsHumanEntry,
  type NightSummary,
  type ReadyEntry,
} from '../../domain/model/night-summary.ts';
import type { LeftOutRule } from '../../domain/policies/rule-record.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';
import {
  groupTitle,
  leftOutReason,
  spendRows,
  statusRows,
  timeRows,
  type Row,
} from './night-rows.ts';

// Text a model or an outside tool wrote must not become a heading, a link, an image or HTML.
const MARKDOWN_SYNTAX = /[\\`[\]<>!#|]/g;

const PULL_REQUEST_URL = /^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/;

/**
 * The morning report as Markdown: first what a person must do, then the rest. All of it comes from the summary,
 * except the text of the Reporter, which stands in a section of its own below.
 */
export function markdownReport(
  { id, summary, narrative }: Report,
  crew: readonly string[],
): string {
  const sections = [
    `# Tech Debt Night Crew report, ${id}`,
    section('Needs a human', needsHumanText(summary)),
    ...(summary.leftOutRules.length === 0
      ? []
      : [section('Rules left out', summary.leftOutRules.map(leftOutLine).join('\n'))]),
    ...(summary.ready.length === 0
      ? []
      : [section('Ready for review', summary.ready.map(readyLine).join('\n'))]),
    section('The night', table(nightRows(summary))),
    ...(spendRows(summary).length === 0 ? [] : [section('Spend', table(spendRows(summary)))]),
    section(
      'What happened',
      `Written by the Reporter. Everything above comes from the ledger and the run log.\n\n${escaped(narrative)}`,
    ),
    section('Crew', crew.map((line) => `- ${escaped(line)}`).join('\n')),
  ];
  return `${sections.join('\n\n')}\n`;
}

function section(title: string, text: string): string {
  return `## ${title}\n\n${text}`;
}

function nightRows(summary: NightSummary): readonly Row[] {
  return [['Tasks', String(summary.totalTasks)], ...statusRows(summary), ...timeRows(summary)];
}

function table(rows: readonly Row[]): string {
  return ['| | |', '|---|---|', ...rows.map(([name, value]) => `| ${name} | ${value} |`)].join(
    '\n',
  );
}

function needsHumanText({ needsHuman }: NightSummary): string {
  return needsHuman.length === 0
    ? 'Nothing.'
    : handOverGroups(needsHuman).map(groupText).join('\n\n');
}

function groupText({ rule, message, entries }: HandOverGroup): string {
  const title = escaped(oneLine(groupTitle(rule, entries.length)));
  return `**${title}:** ${escaped(oneLine(message))}\n\n${entries.map(handOverLine).join('\n')}`;
}

function handOverLine({ key, component, line, reason, pullRequestUrl }: NeedsHumanEntry): string {
  const file = oneLine(component).split('/').at(-1) ?? '';
  const place = `${escaped(file)}${line === undefined ? '' : `, line ${String(line)}`}`;
  const facts = [escaped(key), ...linkTo(pullRequestUrl)].join(', ');
  return `- **${place}** (${facts}): ${escaped(oneLine(reason ?? 'no reason recorded'))}`;
}

function leftOutLine(leftOut: LeftOutRule): string {
  return `- **${escaped(oneLine(leftOut.rule))}**: ${escaped(leftOutReason(leftOut))}`;
}

function readyLine({ key, title, pullRequestUrl }: ReadyEntry): string {
  const [link = escaped(key)] = linkTo(pullRequestUrl);
  return `- ${link} ${escaped(oneLine(title))}`;
}

/** A link only to the address of a pull request, and nothing for any other text. */
function linkTo(url: string | undefined): readonly string[] {
  const pr = PULL_REQUEST_URL.exec(url ?? '')?.[1];
  return url === undefined || pr === undefined ? [] : [`[#${pr}](${url})`];
}

function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function escaped(text: string): string {
  return text.replaceAll(MARKDOWN_SYNTAX, (char) => `\\${char}`);
}
