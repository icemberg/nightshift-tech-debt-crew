import type { NightSummary } from '../../domain/model/night-summary.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';

// Text a model or an outside tool wrote must not become a heading, a link, an image or HTML.
const MARKDOWN_SYNTAX = /[\\`[\]<>!#|]/g;

/**
 * The morning report as Markdown. Every number comes from the summary; the text of the Reporter stands in a
 * section of its own, below them.
 */
export function markdownReport(
  { id, summary, narrative }: Report,
  crew: readonly string[],
): string {
  const sections = [
    `# Night Shift report, ${id}`,
    ['## Numbers', '', '| | |', '|---|---|', ...numberRows(summary)].join('\n'),
    ['## Needs a human', '', ...needsHumanLines(summary)].join('\n'),
    [
      '## What happened',
      '',
      'Written by the Reporter. The numbers above come from the ledger.',
      '',
      escaped(narrative),
    ].join('\n'),
    ['## Crew', '', ...crew.map((line) => `- ${escaped(line)}`)].join('\n'),
  ];
  return `${sections.join('\n\n')}\n`;
}

function numberRows(summary: NightSummary): readonly string[] {
  const { estimatedUsd, coveredUsd, billableUsd } = summary.spend;
  const rows: readonly (readonly [string, string])[] = [
    ['Tasks', String(summary.totalTasks)],
    ...Object.entries(summary.countsByStatus).map(([status, count]): [string, string] => [
      status,
      String(count),
    ]),
    ['Spend, full estimate', dollars(estimatedUsd)],
    ['Spend covered by a subscription', dollars(coveredUsd)],
    ['Spend, billable', dollars(billableUsd)],
    ['Recovered crashes', String(summary.recoveredCrashes)],
  ];
  return rows.map(([name, value]) => `| ${name} | ${value} |`);
}

function needsHumanLines({ needsHuman }: NightSummary): readonly string[] {
  if (needsHuman.length === 0) {
    return ['Nothing.'];
  }
  return needsHuman.map(({ key, reason }) => {
    const oneLine = (reason ?? 'no reason recorded').replaceAll(/\s+/g, ' ').trim();
    return `- **${escaped(key)}**: ${escaped(oneLine)}`;
  });
}

function dollars(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

function escaped(text: string): string {
  return text.replaceAll(MARKDOWN_SYNTAX, (char) => `\\${char}`);
}
