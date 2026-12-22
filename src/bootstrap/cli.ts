import type { CandidateList } from '../application/use-cases/list-candidates.ts';
import { InvalidConfigError, loadConfig } from '../config/schema.ts';
import { NightShiftError } from '../domain/errors.ts';
import type { SonarIssue } from '../domain/model/sonar-issue.ts';
import { nightDate } from '../domain/policies/night-date.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { AUTOSTART_ACTIONS, autostartCommand } from './autostart-command.ts';
import { cleanTargetFirst } from './clean-target.ts';
import { createCrew, type Crew } from './create-crew.ts';
import {
  applyWithoutShift,
  describePrsArguments,
  describePrsCommand,
  type DescribePrsArguments,
} from './describe-prs-command.ts';
import { doctor } from './doctor.ts';
import { createRedactor } from './options.ts';
import { columns, printable, type CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { prefetchCommand } from './prefetch-command.ts';
import { discordReportCommand, htmlReportCommand, reportCommand } from './report-command.ts';
import { resumeCommand } from './resume-command.ts';
import { shiftCommand, type Announce } from './shift-command.ts';
import { stopCommand } from './stop-command.ts';

export interface CliResult {
  /** Safe to print: it holds no secret and no control character but its own line breaks. */
  readonly text: string;
  readonly exitCode: number;
}

type Command = (env: Environment, platform: Platform, announce: Announce) => Promise<CommandOutput>;

const USAGE_EXIT_CODE = 2;
const USAGE = [
  'Usage: npm start -- <command>',
  '',
  '  doctor               check the tools, the settings, the target, SonarQube and the folders',
  '  prefetch             fetch the image and the Maven files that the tests need in the offline sandbox',
  '  scout --dry-run      list the issues the crew would queue now, and change nothing',
  '  shift [--dry-run]    run the night: fix issues until SHIFT_END_TIME, then write the report;',
  '                       a dry run pays for models and Tirion too, but pushes nothing',
  '  stop                 stop the running shift, as Ctrl+C does',
  '  resume               go on with a shift that a crash or a restart cut short; else do nothing',
  '  autostart install | remove | status',
  '                       let the system run resume every 5 minutes, without a window',
  '  report [YYYY-MM-DD]  show the numbers of this night, or of the night that began on that date',
  '  report YYYY-MM-DD --html | --discord',
  '                       build the page of that night again from its log and ledger, or send its message to',
  '                       Discord, once',
  '  describe-prs --night YYYY-MM-DD [--apply]',
  '                       show what the pull requests of that night would say with the text of today;',
  '                       only --apply writes it, and only while no shift runs',
];

// It becomes part of a path, so nothing but a date may pass.
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Runs one command. Every failure is a result too, so nothing unchecked reaches the terminal. `print` gets
 * what a long command says before its result, just as safe to show.
 */
export async function runCli(
  args: readonly string[],
  env: Environment,
  platform: Platform,
  print: (text: string) => void = () => undefined,
): Promise<CliResult> {
  const redactor = createRedactor(env);
  const announce: Announce = (lines) => {
    print(printable(lines, redactor));
  };
  const { lines, exitCode } = await outputOf(commandFor(args), env, platform, announce);
  return Object.freeze({ text: printable(lines, redactor), exitCode });
}

/** The commands without arguments of their own. */
const PLAIN_COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  ['doctor', inCleanTarget(doctor)],
  ['prefetch', inCleanTarget(prefetchCommand)],
  ['shift', (env, platform, announce) => shiftCommand(env, platform, announce, false)],
  ['stop', stopCommand],
  ['resume', resumeCommand],
  ['report', (env, platform) => reportCommand(env, platform)],
]);

function commandFor([name = '', ...rest]: readonly string[]): Command | undefined {
  if (rest.length === 0) {
    return PLAIN_COMMANDS.get(name);
  }
  if (name === 'describe-prs') {
    const parsed = describePrsArguments(rest);
    return parsed === undefined ? undefined : describePrs(parsed);
  }
  if (name === 'report') {
    return reportOn(rest);
  }
  const [option = ''] = rest;
  return rest.length === 1 ? commandWith(name, option) : undefined;
}

function reportOn([night = '', option, ...more]: readonly string[]): Command | undefined {
  if (!NIGHT.test(night) || more.length > 0) {
    return undefined;
  }
  switch (option) {
    case undefined:
      return (env, platform) => reportCommand(env, platform, night);
    case '--html':
      return inCleanTarget((env, platform) => htmlReportCommand(env, platform, night));
    case '--discord':
      return (env, platform) => discordReportCommand(env, platform, night);
    default:
      return undefined;
  }
}

function describePrs(parsed: DescribePrsArguments): Command {
  const { night, apply } = parsed;
  const describe: Command = (env, platform) =>
    describePrsCommand(crewOf(env, platform, night).crew, parsed);
  return apply
    ? (env, platform, announce) =>
        applyWithoutShift(loadConfig(env), platform, night, () => describe(env, platform, announce))
    : inCleanTarget(describe);
}

function commandWith(name: string, option: string): Command | undefined {
  // Only the shift queues tasks, so that the Scout's choice and its briefs are never skipped.
  if (name === 'scout' && option === '--dry-run') {
    return inCleanTarget(scoutDryRun);
  }
  if (name === 'shift' && option === '--dry-run') {
    return (env, platform, announce) => shiftCommand(env, platform, announce, true);
  }
  const action = AUTOSTART_ACTIONS.find((known) => known === option);
  return name === 'autostart' && action !== undefined
    ? (env, platform) => autostartCommand(env, platform, action)
    : undefined;
}

/** For a command that runs git in the target: first clears away what a shift that crashed left there. */
function inCleanTarget(command: Command): Command {
  return async (env, platform, announce) => {
    await cleanTargetFirst(env, platform);
    return command(env, platform, announce);
  };
}

async function outputOf(
  command: Command | undefined,
  env: Environment,
  platform: Platform,
  announce: Announce,
): Promise<CommandOutput> {
  if (command === undefined) {
    return { lines: USAGE, exitCode: USAGE_EXIT_CODE };
  }
  try {
    return await command(env, platform, announce);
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
  const { candidates, rejected, alreadyKnown, alreadyPublished, handedOver, ruleLeftOut } = list;
  const { overRoundCap, overCap } = list;
  if (list.budgetReached) {
    return 'No candidates: this night has already spent MAX_RUN_USD';
  }
  const beforeCaps = rejected + alreadyKnown + alreadyPublished + handedOver + ruleLeftOut;
  const leftOutCount = beforeCaps + overRoundCap + overCap;
  if (candidates.length + leftOutCount === 0) {
    return 'No open issues of the rules in ALLOWED_RULES. SonarQube also says this for a project it does not know: run doctor';
  }
  const leftOut = [
    `${String(rejected)} refused by the policy`,
    `${String(alreadyKnown)} already in the ledger`,
    `${String(alreadyPublished)} already on GitHub`,
    `${String(handedOver)} waiting for a human`,
    `${String(ruleLeftOut)} of a rule left out tonight`,
    `${String(overRoundCap)} over MAX_TASKS_PER_SCOUT`,
    `${String(overCap)} over MAX_TASKS_PER_NIGHT`,
  ];
  return `Candidates: ${String(candidates.length)}. Left out: ${leftOut.join(', ')}`;
}
