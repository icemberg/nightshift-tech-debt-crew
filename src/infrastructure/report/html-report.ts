import { createHash } from 'node:crypto';

import {
  handOverGroups,
  type HandOverGroup,
  type NeedsHumanEntry,
  type ReadyEntry,
} from '../../domain/model/night-summary.ts';
import { sonarIssueUrl, type SonarProject } from '../../domain/policies/pull-request-text.ts';
import { truncateUntrusted } from '../../domain/policies/untrusted-text.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';
import { STYLE } from './html-style.ts';
import type { LocalTimes } from './local-time.ts';
import { Markup, markup } from './markup.ts';
import { duration, groupTitle, leftOutReason, roundDollars, statusRows } from './night-rows.ts';
import { counted, headline, pullRequestAt, troubleLines } from './report-words.ts';
import { timelineSvg } from './timeline-svg.ts';

export interface HtmlReportOptions {
  readonly times: LocalTimes;
  /** The project the issues are in, for the links to them. */
  readonly project: SonarProject;
}

const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');
// Nothing runs and nothing loads: the page is this one file, and its own style is all it may use.
const POLICY = new Markup(
  `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'`,
);

// What a page has room for. Text from outside can be of any length.
const MAX_NAME_CHARS = 120;
const MAX_LINE_CHARS = 400;
const MAX_REASON_CHARS = 2_000;

/** Statuses with a number of their own at the top. */
const SHOWN: ReadonlySet<string> = new Set(['READY', 'NEEDS_HUMAN', 'MERGED']);

/**
 * The morning report as one page that needs nothing else: what a person must do, the numbers, what went wrong,
 * then the rest. Only code builds a link, and only to a pull request or an issue in SonarQube.
 */
export function htmlReport(report: Report, options: HtmlReportOptions): string {
  const { times } = options;
  const { id } = report;
  const page = markup`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tech Debt Night Crew, ${id}</title>
<style>${new Markup(STYLE)}</style>
</head>
<body>
<main>
${[header(report, times), needsYou(report, options), numbers(report), wentWrong(report, times)]}
${[timelineSection(report, times), readyForReview(report), reporterWords(report), footer(report)]}
</main>
</body>
</html>
`;
  return page.text;
}

function header(report: Report, times: LocalTimes): Markup {
  const { id, timeline, isBuiltAfterwards } = report;
  const notes = [
    ...(timeline === undefined ? [] : [times.range(timeline.from, timeline.to)]),
    ...(isBuiltAfterwards ? ["Built afterwards from that night's log and ledger."] : []),
  ];
  return markup`<header>
<p class="over">Tech Debt Night Crew, night of ${id}</p>
<h1>${headline(report)}</h1>
${notes.map((line) => markup`<p class="small">${line}</p>`)}
</header>`;
}

function section(title: string, ...parts: readonly Markup[]): Markup {
  return markup`<section>\n<h2>${title}</h2>\n${parts}\n</section>`;
}

function needsYou({ summary, reviews }: Report, { project }: HtmlReportOptions): Markup {
  const groups = handOverGroups(summary.needsHuman).map((group) => groupCard(group, project));
  const cards = [...groups, ...reviewCard(reviews)];
  return section('Needs you', ...(cards.length === 0 ? [markup`<p>Nothing.</p>`] : cards));
}

function groupCard({ rule, message, entries }: HandOverGroup, project: SonarProject): Markup {
  return markup`<div class="card">
<h3><span class="badge bad">Decide</span> ${cut(groupTitle(rule, entries.length), MAX_NAME_CHARS)}</h3>
<p>${cut(message, MAX_LINE_CHARS)}</p>
${entries.map((entry) => handOver(entry, project))}
</div>`;
}

function handOver(entry: NeedsHumanEntry, project: SonarProject): Markup {
  const { key, component, line, reason, pullRequestUrl } = entry;
  const file = cut(component.split('/').at(-1) ?? '', MAX_NAME_CHARS);
  const place = `${file}${line === undefined ? '' : `, line ${String(line)}`}`;
  const pr = pullRequestAt(pullRequestUrl);
  return markup`<details>
<summary>${place}</summary>
<p>${cut(reason ?? 'No reason was recorded.', MAX_REASON_CHARS)}</p>
<p><a href="${sonarIssueUrl(project, key)}">Open in SonarQube</a>${pr === undefined ? '' : markup` <a href="${pr.url}">Pull request #${pr.number}</a>`}</p>
</details>`;
}

function reviewCard({ flagged, unchecked }: Report['reviews']): readonly Markup[] {
  const list = markup`<h3><span class="badge warn">Look closely</span> ${counted(flagged.length, 'pull request')} to review carefully</h3>
<ul>
${flagged.map((entry) => pullRequestLine(entry, entry.reasons.join(', ')))}
</ul>`;
  const left = markup`<p>${counted(unchecked, 'pull request')} could not be checked for weakened tests.</p>`;
  const parts = [...(flagged.length === 0 ? [] : [list]), ...(unchecked === 0 ? [] : [left])];
  return parts.length === 0 ? [] : [markup`<div class="card">\n${parts}\n</div>`];
}

function pullRequestLine({ key, title, pullRequestUrl }: ReadyEntry, note?: string): Markup {
  const pr = pullRequestAt(pullRequestUrl);
  const link = pr === undefined ? markup`${key}` : markup`<a href="${pr.url}">#${pr.number}</a>`;
  const badge =
    note === undefined ? '' : markup` <span class="badge warn">${cut(note, MAX_LINE_CHARS)}</span>`;
  return markup`<li>${link} ${cut(title, MAX_LINE_CHARS)}${badge}</li>`;
}

function numbers({ summary }: Report): Markup {
  const { countsByStatus, times, totalTasks, spend } = summary;
  const unattended =
    times === undefined
      ? 'none'
      : duration(Date.parse(times.endedAt) - Date.parse(times.startedAt));
  const figure = (label: string, value: string, tone = ''): Markup =>
    markup`<div><dt>${label}</dt> <dd class="${tone}">${value}</dd></div>`;
  const others = statusRows(summary).filter(([status]) => !SHOWN.has(status));
  const also = others.map(([status, count]) => `${count} ${status}`).join(', ');
  return section(
    'The night in numbers',
    markup`<dl class="numbers">
${[
  figure('Unattended', unattended),
  figure('Issues taken', String(totalTasks)),
  figure('Ready for review', String(countsByStatus.READY), 'ok'),
  figure('Needs a human', String(countsByStatus.NEEDS_HUMAN), 'bad'),
  figure('Merged', String(countsByStatus.MERGED)),
  figure('Billable cost', roundDollars(spend.billableUsd)),
  figure('Covered cost', roundDollars(spend.coveredUsd)),
]}
</dl>`,
    ...(also === '' ? [] : [markup`<p class="small">Also: ${also}.</p>`]),
  );
}

function wentWrong(report: Report, times: LocalTimes): Markup {
  const lines = [
    ...troubleLines(report, times),
    ...report.summary.leftOutRules.map((rule) => ({
      what: `${rule.rule} was left out`,
      detail: leftOutReason(rule).replace(/\.$/, ''),
    })),
  ].map(
    ({ what, detail }) =>
      markup`<li><strong>${cut(what, MAX_LINE_CHARS)}:</strong> ${cut(detail, MAX_REASON_CHARS)}.</li>`,
  );
  return section(
    'What went wrong',
    lines.length === 0 ? markup`<p>Nothing went wrong.</p>` : markup`<ul>\n${lines}\n</ul>`,
  );
}

function timelineSection({ timeline, reviews }: Report, times: LocalTimes): Markup {
  if (timeline === undefined) {
    return section('Timeline', markup`<p>No shift ran, so there is no timeline.</p>`);
  }
  const { from, to, notStarted } = timeline;
  const isOne = notStarted === 1;
  const left = `${counted(notStarted, 'issue')} ${isOne ? 'was' : 'were'} queued, but nobody began ${isOne ? 'it' : 'them'}.`;
  return section(
    'Timeline',
    markup`<p class="small">${times.range(from, to)}. Each dot is a Scout round, each bar one issue from its first step to its last. An outage is shaded.</p>`,
    markup`<div class="night">\n${timelineSvg(timeline, new Set(reviews.flagged.map(({ key }) => key)), times)}\n</div>`,
    ...(notStarted === 0 ? [] : [markup`<p class="small">${left}</p>`]),
  );
}

function readyForReview({ summary, reviews }: Report): Markup {
  const flagged = new Set(reviews.flagged.map(({ key }) => key));
  const lines = summary.ready.map((entry) =>
    pullRequestLine(entry, flagged.has(entry.key) ? 'review carefully' : undefined),
  );
  return section(
    `Ready for review, ${String(lines.length)}`,
    lines.length === 0 ? markup`<p>Nothing.</p>` : markup`<ul>\n${lines}\n</ul>`,
  );
}

function reporterWords({ narrative }: Report): Markup {
  const words =
    narrative ??
    "That night's log does not hold the Reporter's text. It is in the Markdown report beside this page.";
  return section("In the Reporter's words", markup`<p>${cut(words, MAX_REASON_CHARS)}</p>`);
}

function footer({ crew, summary }: Report): Markup {
  const { estimatedUsd, coveredUsd, billableUsd, unknown } = summary.spend;
  const guessed =
    unknown === undefined
      ? ''
      : ` ${counted(unknown.runs, 'run')} of unknown cost ${unknown.runs === 1 ? 'is' : 'are'} in it at the worst case, together ${roundDollars(unknown.usd)}.`;
  const spend = `${roundDollars(estimatedUsd)} at API prices, of which ${roundDollars(coveredUsd)} was covered by a subscription and ${roundDollars(billableUsd)} is billable.${guessed}`;
  return markup`<footer class="small">
<p><strong>Crew:</strong> ${cut(crew.join('; '), MAX_LINE_CHARS)}</p>
<p><strong>Spend:</strong> ${spend}</p>
</footer>`;
}

/** Cuts text from outside, with a visible mark where it was cut. */
function cut(text: string, maxChars: number): string {
  return truncateUntrusted(text, maxChars).text;
}
