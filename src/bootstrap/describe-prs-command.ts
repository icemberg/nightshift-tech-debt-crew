import type { PullRequestChange } from '../application/use-cases/describe-pull-requests.ts';
import type { Config } from '../config/schema.ts';
import { NEEDS_HUMAN_LABEL } from '../domain/policies/handover-note.ts';
import { withoutShift } from './clean-target.ts';
import type { Crew } from './create-crew.ts';
import type { CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { described } from './shift-command.ts';

export interface DescribePrsArguments {
  readonly night: string;
  readonly apply: boolean;
}

// It becomes part of a path, so nothing but a date may pass.
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;

/** `--night <date>` and, before or after it, `--apply`; undefined for anything else. */
export function describePrsArguments(args: readonly string[]): DescribePrsArguments | undefined {
  const at = args.indexOf('--night');
  const night = at === -1 ? '' : (args[at + 1] ?? '');
  const rest = args.filter((_arg, index) => index !== at && index !== at + 1);
  const isKnown = rest.length === 0 || (rest.length === 1 && rest[0] === '--apply');
  return NIGHT.test(night) && isKnown ? { night, apply: rest.length === 1 } : undefined;
}

/** Shows what the pull requests of a night would say now, and writes it only with `--apply`. */
export async function describePrsCommand(
  { describePullRequests }: Pick<Crew, 'describePullRequests'>,
  { night, apply }: DescribePrsArguments,
): Promise<CommandOutput> {
  const changes = await describePullRequests.execute({ apply });
  if (changes.length === 0) {
    return { lines: [`Night ${night}: no pull request was recorded`], exitCode: 1 };
  }
  const changed = changes.filter(isChanged);
  const total = `${String(changes.length)} pull request${changes.length === 1 ? '' : 's'}`;
  const lines = [
    `Night ${night}`,
    ...changes
      .filter((change) => isChanged(change) || change.skipped !== undefined)
      .flatMap(linesOf),
    `${String(changed.length)} of ${total} ${apply ? 'changed' : 'would change'}`,
    ...(apply ? [] : ['Nothing was changed. Run it again with --apply to write this.']),
  ];
  return { lines, exitCode: 0 };
}

/** A shift may write the same pull requests, so writing them needs the lock. */
export async function applyWithoutShift(
  config: Config,
  platform: Platform,
  night: string,
  apply: () => Promise<CommandOutput>,
): Promise<CommandOutput> {
  const result = await withoutShift(config, platform, night, apply);
  if (result.kind === 'DONE') {
    return result.value;
  }
  const line = `Nothing was changed: a shift runs ${described(result.running)}`;
  return { lines: [line], exitCode: 1 };
}

function isChanged({ title, body, comment, label }: PullRequestChange): boolean {
  return title !== undefined || body || comment || label;
}

function linesOf(change: PullRequestChange): readonly string[] {
  const { pr, key, title, body, comment, label, changesExpectedValues, skipped } = change;
  return [
    `#${String(pr)}  ${key}`,
    ...(skipped === undefined ? [] : [`    left alone: ${skipped}`]),
    ...(title === undefined ? [] : [`    title: ${title.from}`, `       ->  ${title.to}`]),
    ...(body ? ['    body:  rewritten'] : []),
    ...(changesExpectedValues ? ['    note:  changes expected values: review carefully'] : []),
    ...(comment ? ['    comment: why it needs a person'] : []),
    ...(label ? [`    label: ${NEEDS_HUMAN_LABEL.name}`] : []),
  ];
}
