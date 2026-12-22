import { join } from 'node:path';

import { loadConfig, type Config } from '../config/schema.ts';
import { DISCORD_FAILED_EVENT, discordState } from '../domain/policies/discord-record.ts';
import { nightDate } from '../domain/policies/night-date.ts';
import type { ReportPublisher } from '../domain/ports/report-publisher.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { HTML_REPORT_FILE } from '../infrastructure/report/html-report-publisher.ts';
import { withoutShift } from './clean-target.ts';
import { createDiscordPublisher, createHtmlPublisher } from './container.ts';
import { createCrew, type Crew } from './create-crew.ts';
import { summaryLines, type CommandOutput } from './output.ts';
import type { Platform } from './platform.ts';
import { described } from './shift-command.ts';

/** Shows the numbers of a night: of this one, unless a date is given. Reads only. */
export async function reportCommand(
  env: Environment,
  platform: Platform,
  date?: string,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const night = date ?? nightDate(platform.clock.now(), config.SHIFT_END_TIME);
  const crew = createCrew(config, platform, night);
  if (await isUnknown(crew)) {
    return nothingRecorded(night);
  }
  const summary = await crew.buildNightSummary.execute();
  return { lines: [`Night ${night}`, ...summaryLines(summary)], exitCode: 0 };
}

/** Builds the page of an earlier night again. It runs git in the target, to read what each fix changed. */
export async function htmlReportCommand(
  env: Environment,
  platform: Platform,
  night: string,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const crew = createCrew(config, platform, night);
  if (await isUnknown(crew)) {
    return nothingRecorded(night);
  }
  await createHtmlPublisher(config, platform, night).publish(await crew.buildReport.rebuild(night));
  const path = join(config.RUNS_DIR, night, HTML_REPORT_FILE);
  return { lines: [`Night ${night}: the page is ${path}`], exitCode: 0 };
}

/**
 * Sends the Discord message of an earlier night, once: the log of that night keeps the record, as in a shift. It
 * holds the lock meanwhile, so neither a shift nor a second start of this command can send it too.
 */
export async function discordReportCommand(
  env: Environment,
  platform: Platform,
  night: string,
): Promise<CommandOutput> {
  const config = loadConfig(env);
  const crew = createCrew(config, platform, night);
  const publisher = createDiscordPublisher(config, platform, crew.runLog);
  if (publisher === undefined) {
    return { lines: ['Nothing was sent: DISCORD_WEBHOOK_URL is not set'], exitCode: 1 };
  }
  if (await isUnknown(crew)) {
    return nothingRecorded(night);
  }
  return sendAlone(config, platform, { night, crew, publisher });
}

interface Sending {
  readonly night: string;
  readonly crew: Crew;
  readonly publisher: ReportPublisher;
}

async function sendAlone(
  config: Config,
  platform: Platform,
  sending: Sending,
): Promise<CommandOutput> {
  const result = await withoutShift(config, platform, sending.night, () => send(sending));
  if (result.kind === 'REFUSED') {
    const line = `Nothing was sent: a shift runs ${described(result.running)}`;
    return { lines: [line], exitCode: 1 };
  }
  return {
    lines: [`Night ${sending.night}: ${result.value.said}`],
    exitCode: result.value.exitCode,
  };
}

async function send({
  night,
  crew,
  publisher,
}: Sending): Promise<{ readonly said: string; readonly exitCode: number }> {
  const before = discordState(await crew.runLog.readAll());
  if (before === 'SENT') {
    return { said: 'nothing was sent, since its message went to Discord before', exitCode: 1 };
  }
  if (before === 'UNKNOWN') {
    const said =
      'nothing was sent, since an earlier try may have arrived. Look for it in the channel';
    return { said, exitCode: 1 };
  }
  const outcome = await publisher.publish(await crew.buildReport.rebuild(night));
  return outcome === 'SENT'
    ? { said: 'the message went to Discord', exitCode: 0 }
    : { said: await whyNotSent(crew), exitCode: 1 };
}

async function whyNotSent({ runLog }: Crew): Promise<string> {
  const events = await runLog.readAll();
  const code = events.findLast(({ event }) => event === DISCORD_FAILED_EVENT)?.data.code;
  const next =
    discordState(events) === 'FAILED'
      ? 'Check DISCORD_WEBHOOK_URL, then run this again'
      : 'It may have arrived, so it is not sent again. Look for it in the channel';
  return `Discord did not take the message (${String(code)}). ${next}`;
}

async function isUnknown({ ledger, runLog }: Crew): Promise<boolean> {
  return (await ledger.all()).length === 0 && (await runLog.readAll()).length === 0;
}

function nothingRecorded(night: string): CommandOutput {
  return { lines: [`Night ${night}: nothing was recorded`], exitCode: 1 };
}
