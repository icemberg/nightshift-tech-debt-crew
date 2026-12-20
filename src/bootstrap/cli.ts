import type { CandidateList } from '../application/use-cases/list-candidates.ts';
import { InvalidConfigError, loadConfig } from '../config/schema.ts';
import { NightShiftError } from '../domain/errors.ts';
import type { NightSummary } from '../domain/model/night-summary.ts';
import type { SonarIssue } from '../domain/model/sonar-issue.ts';
import { nightDate } from '../domain/policies/night-date.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { createCrew, createRedactor, type Crew, type Platform } from './container.ts';
import { doctor } from './doctor.ts';
import { columns, printable, type CommandOutput } from './output.ts';

export interface CliResult {
  /** Safe to print: it holds no secret and no control character but its own line breaks. */
  readonly text: string;
  readonly exitCode: number;
}

type Command = (env: Environment, platform: Platform) => Promise<CommandOutput>;

const USAGE_EXIT_CODE = 2;
const USAGE = [
  'Usage: npm start -- <command>',
  '',
  '  doctor               check the tools, the settings, the target, SonarQube and the folders',
  '  scout --dry-run      list the issues the crew would queue now, and change nothing',
  '  report [YYYY-MM-DD]  show the numbers of this night, or of the night that began on that date',
];

// It becomes part of a path, so nothing but a date may pass.
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;

/** Runs one command. Every failure is a result too, so nothing unchecked reaches the terminal. */
export async function runCli(
  args: readonly string[],
  env: Environment,
  platform: Platform,
): Promise<CliResult> {
  const { lines, exitCode } = await outputOf(commandFor(args), env, platform);
  return Object.freeze({ text: printable(lines, createRedactor(env)), exitCode });
}

function commandFor([name, ...rest]: readonly string[]): Command | undefined {
  const [option] = rest;
  if (name === 'doctor' && rest.length === 0) {
    return doctor;
  }
  // Without --dry-run it would queue tasks that nothing can work on yet (BUILD_PLAN.md Step 6).
  if (name === 'scout' && rest.length === 1 && option === '--dry-run') {
    return scoutDryRun;
  }
  if (name === 'report' && rest.length <= 1 && (option === undefined || NIGHT.test(option))) {
    return (env, platform) => report(env, platform, option);
  }
  return undefined;
}

async function outputOf(
  command: Command | undefined,
  env: Environment,
  platform: Platform,
): Promise<CommandOutput> {
  if (command === undefined) {
    return { lines: USAGE, exitCode: USAGE_EXIT_CODE };
  }
  try {
    return await command(env, platform);
  } catch (error) {
    return { lines: errorLines(error), exitCode: 1 };
  }
}

function errorLines(error: unknown): readonly string[] {
  if (error instanceof InvalidConfigError) {
    const problems = [...error.problems].map(([name, reasons]) => [name, reasons.join('; ')]);
    return ['Invalid settings:', ...columns(problems)];
  }
  if (error instanceof NightShiftError) {
    return [`Failed (${error.code}): ${error.message}`];
  }
  return [`Failed: ${error instanceof Error ? error.message : String(error)}`];
}

function crewOf(
  env: Environment,
  platform: Platform,
  date?: string,
): { readonly crew: Crew; readonly night: string } {
  const config = loadConfig(env);
  const night = date ?? nightDate(platform.clock.now(), config.SHIFT_END_TIME);
  return { crew: createCrew(config, platform, night), night };
}

async function scoutDryRun(env: Environment, platform: Platform): Promise<CommandOutput> {
  const { crew, night } = crewOf(env, platform);
  const list = await crew.listCandidates.execute();
  const lines = [
    `Night ${night}, dry run: nothing is queued or changed`,
    ...columns(list.candidates.map(candidateRow)),
    selectionLine(list),
  ];
  return { lines, exitCode: 0 };
}

function candidateRow(issue: SonarIssue): readonly string[] {
  const line = issue.line === undefined ? '' : `:${String(issue.line)}`;
  const effort = `${String(issue.effortMinutes)} min`;
  return [issue.key, issue.rule, issue.severity, effort, `${issue.component}${line}`];
}

function selectionLine(list: CandidateList): string {
  const { candidates, rejected, alreadyKnown, alreadyPublished, overCap, budgetReached } = list;
  if (budgetReached) {
    return 'No candidates: this night has already spent MAX_RUN_USD';
  }
  if (candidates.length + rejected + alreadyKnown + alreadyPublished + overCap === 0) {
    return 'No open issues. SonarQube also says this for a project it does not know: run doctor';
  }
  const leftOut = [
    `${String(rejected)} refused by the policy`,
    `${String(alreadyKnown)} already in the ledger`,
    `${String(alreadyPublished)} already on GitHub`,
    `${String(overCap)} over MAX_TASKS_PER_NIGHT`,
  ];
  return `Candidates: ${String(candidates.length)}. Left out: ${leftOut.join(', ')}`;
}

async function report(
  env: Environment,
  platform: Platform,
  date: string | undefined,
): Promise<CommandOutput> {
  const { crew, night } = crewOf(env, platform, date);
  const summary = await crew.buildNightSummary.execute();
  if (summary.totalTasks === 0 && (await crew.runLog.readAll()).length === 0) {
    return { lines: [`Night ${night}: nothing was recorded`], exitCode: 1 };
  }
  return { lines: [`Night ${night}`, ...summaryLines(summary)], exitCode: 0 };
}

function dollars(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

function summaryLines(summary: NightSummary): readonly string[] {
  const counts = Object.entries(summary.countsByStatus).map(([status, count]) => [
    `  ${status}`,
    String(count),
  ]);
  const needsHuman = summary.needsHuman.map(({ key, reason }) => [
    `  ${key}`,
    reason ?? 'no reason recorded',
  ]);
  return [
    ...columns([
      ['Tasks', String(summary.totalTasks)],
      ...counts,
      ['Spend, full estimate', dollars(summary.spend.estimatedUsd)],
      ['  covered by subscription', dollars(summary.spend.coveredUsd)],
      ['  billable', dollars(summary.spend.billableUsd)],
      ['Recovered crashes', String(summary.recoveredCrashes)],
    ]),
    ...(needsHuman.length === 0 ? [] : ['Needs a human', ...columns(needsHuman)]),
  ];
}
