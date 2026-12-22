import { handOverGroups, type NightSummary } from '../domain/model/night-summary.ts';
import type { SecretRedactor } from '../infrastructure/logging/secret-redactor.ts';
import {
  groupTitle,
  leftOutReason,
  spendRows,
  statusRows,
  timeRows,
} from '../infrastructure/report/night-rows.ts';

/** What a command wants to print, one entry per line, and how the process ends. */
export interface CommandOutput {
  readonly lines: readonly string[];
  readonly exitCode: number;
}

// Control and format characters, line breaks included. Printed as they are, text from outside could
// clear the terminal, fake another line or show itself in another order.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const MAX_LINE_CHARS = 1_000;

/** The only way to the terminal: each entry stays one line, without secrets or control characters. */
export function printable(lines: readonly string[], redactor: SecretRedactor): string {
  return lines
    .map((line) => redactor.redact(line).replaceAll(UNPRINTABLE, ' '))
    .map((line) => (line.length <= MAX_LINE_CHARS ? line : `${line.slice(0, MAX_LINE_CHARS)}...`))
    .join('\n');
}

export const NO_SANDBOX_WARNING =
  "the target's tests run directly on this machine, with your rights, because TEST_SANDBOX=local";

/** The numbers of a night, and who needs a human. */
export function summaryLines(summary: NightSummary): readonly string[] {
  const needsHuman = handOverGroups(summary.needsHuman).flatMap(({ rule, message, entries }) => [
    `  ${groupTitle(rule, entries.length)}: ${message}`,
    ...columns(entries.map(({ key, reason }) => [`    ${key}`, reason ?? 'no reason recorded'])),
  ]);
  const leftOut = summary.leftOutRules.map((rule) => `  ${rule.rule}: ${leftOutReason(rule)}`);
  return [
    ...columns([
      ['Tasks', String(summary.totalTasks)],
      ...statusRows(summary).map(([status, count]) => [`  ${status}`, count]),
      ...timeRows(summary),
      ...spendRows(summary),
    ]),
    ...(leftOut.length === 0 ? [] : ['Rules left out', ...leftOut]),
    ...(needsHuman.length === 0 ? [] : ['Needs a human', ...needsHuman]),
  ];
}

/** Lines the cells of each row up in columns; the last cell of a row keeps its own length. */
export function columns(rows: readonly (readonly string[])[]): readonly string[] {
  const widthOf = (column: number): number =>
    Math.max(...rows.map((row) => row.at(column)?.length ?? 0));
  return rows.map((row) =>
    row
      .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widthOf(column))))
      .join('  '),
  );
}
