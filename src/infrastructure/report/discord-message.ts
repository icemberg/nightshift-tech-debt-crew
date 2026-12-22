import { handOverGroups } from '../../domain/model/night-summary.ts';
import { inertMarkdown } from '../../domain/policies/inert-markdown.ts';
import { truncateUntrusted } from '../../domain/policies/untrusted-text.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';
import type { LocalTimes } from './local-time.ts';
import { groupTitle, roundDollars } from './night-rows.ts';
import { counted, pullRequestAt, troubleLines } from './report-words.ts';

/** The body of a Discord webhook (https://docs.discord.com/developers/resources/webhook, Execute Webhook). */
export interface DiscordMessage {
  readonly content: string;
  /** An empty list: whatever the text holds, it pings nobody. */
  readonly allowed_mentions: { readonly parse: readonly [] };
  readonly flags: number;
}

/** Discord's own limit. The cuts below keep the message far under it. */
const MAX_MESSAGE_CHARS = 2_000;
const MAX_ITEMS = 3;
const MAX_TITLE_CHARS = 80;
const MAX_TEXT_CHARS = 160;
/** Shows no preview of the link. */
const SUPPRESS_EMBEDS = 4;

/** The night in one short message. `pullRequestsUrl` is the only link in it. */
export function discordMessage(
  report: Report,
  { times, pullRequestsUrl }: { readonly times: LocalTimes; readonly pullRequestsUrl: string },
): DiscordMessage {
  const { id, timeline } = report;
  const wrong = troubleLines(report, times).map(({ what }) => what);
  const lines = [
    `**Tech Debt Night Crew, night of ${id}**`,
    ...(timeline === undefined ? [] : [times.range(timeline.from, timeline.to)]),
    numbersLine(report),
    '',
    ...needsYouLines(report),
    `**What went wrong:** ${wrong.length === 0 ? 'nothing' : inertMarkdown(wrong.join('; '), 400)}.`,
    pullRequestsUrl,
  ];
  return Object.freeze({
    content: truncateUntrusted(lines.join('\n'), MAX_MESSAGE_CHARS).text,
    allowed_mentions: { parse: [] },
    flags: SUPPRESS_EMBEDS,
  } as const);
}

function numbersLine({ summary }: Report): string {
  const { countsByStatus: counts, totalTasks, spend } = summary;
  const issues = `${counted(totalTasks, 'issue')} taken: ${String(counts.READY)} ready for review, ${String(counts.NEEDS_HUMAN)} need a human, ${String(counts.MERGED)} merged.`;
  return `${issues} ${roundDollars(spend.billableUsd)} billable, ${roundDollars(spend.coveredUsd)} covered.`;
}

function needsYouLines({ summary, reviews }: Report): readonly string[] {
  const groups = handOverGroups(summary.needsHuman).map(
    ({ rule, message, entries }) =>
      `- ${inertMarkdown(groupTitle(rule, entries.length), MAX_TITLE_CHARS)}: ${inertMarkdown(message, MAX_TEXT_CHARS)}`,
  );
  const flagged = reviews.flagged.map(({ key, title, pullRequestUrl, reasons }) => {
    const pr = pullRequestAt(pullRequestUrl);
    const name = pr === undefined ? inertMarkdown(key, MAX_TITLE_CHARS) : `#${pr.number}`;
    const why = inertMarkdown(reasons.join(', '), MAX_TITLE_CHARS);
    return `- ${name} ${inertMarkdown(title, MAX_TEXT_CHARS)}, ${why}`;
  });
  const items = [...groups, ...flagged];
  if (items.length === 0) {
    return ['**Needs you:** nothing.'];
  }
  const counts = [
    ...(groups.length === 0 ? [] : [`${counted(summary.needsHuman.length, 'issue')} to decide`]),
    ...(flagged.length === 0
      ? []
      : [`${counted(flagged.length, 'pull request')} to review carefully`]),
  ];
  const left = items.length - MAX_ITEMS;
  return [
    `**Needs you: ${counts.join(', ')}**`,
    ...items.slice(0, MAX_ITEMS),
    ...(left > 0 ? [`- and ${String(left)} more`] : []),
    '',
  ];
}
