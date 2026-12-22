import type { WaitAsAsked } from '../../application/rate-limits.ts';
import { InfrastructureError } from '../../domain/errors.ts';
import {
  DISCORD_FAILED_EVENT,
  DISCORD_SENDING_EVENT,
  DISCORD_SENT_EVENT,
  discordState,
} from '../../domain/policies/discord-record.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../domain/ports/report-publisher.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { HttpSender } from '../http/http-client.ts';
import type { SecretRedactor } from '../logging/secret-redactor.ts';
import { discordMessage } from './discord-message.ts';
import { localTimes } from './local-time.ts';
import { redactedReport } from './redacted-report.ts';

export interface DiscordReportPublisherOptions {
  /** A secret: whoever has it can post. It appears in no log, error or output. */
  readonly webhookUrl: string;
  /** The list of pull requests of the target, the one link in the message. */
  readonly pullRequestsUrl: string;
  readonly timeZone: string;
  readonly redactor: SecretRedactor;
  /** Begins to count the time for the waits of one message. */
  readonly createWaiter: () => WaitAsAsked;
}

// After these Discord surely has no message: it refused the request, or the request never left.
const REFUSED =
  /^(?:HTTP_4\d\d|HTTP_AUTH|HTTP_REDIRECT|HTTP_INVALID_REQUEST|RATE_LIMIT_OUTLASTS_SHIFT)$/;
const NEVER_LEFT: ReadonlySet<unknown> = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN']);

/**
 * Sends the night to a Discord channel as one short message. The run log of the night says whether it was sent, so
 * it goes out once, also over a restart. A failure is logged, and is no error: the night does not depend on it.
 */
export class DiscordReportPublisher implements ReportPublisher {
  readonly #sender: HttpSender;
  readonly #runLog: RunLog;
  readonly #options: DiscordReportPublisherOptions;

  public constructor(sender: HttpSender, runLog: RunLog, options: DiscordReportPublisherOptions) {
    this.#sender = sender;
    this.#runLog = runLog;
    this.#options = options;
  }

  public async publish(report: Report): Promise<PublishOutcome> {
    const state = discordState(await this.#runLog.readAll());
    if (state === 'SENT' || state === 'UNKNOWN') {
      return 'ALREADY_SENT';
    }
    const { redactor, timeZone, pullRequestsUrl, createWaiter } = this.#options;
    const times = localTimes(timeZone);
    const body = discordMessage(redactedReport(report, redactor), { times, pullRequestsUrl });
    const request = { name: 'discord.report', url: this.#address(), body };
    await this.#runLog.append({ level: 'info', event: DISCORD_SENDING_EVENT, data: {} });
    try {
      await createWaiter()(() => this.#sender.post(request));
    } catch (error) {
      if (!(error instanceof InfrastructureError)) {
        throw error;
      }
      const data = { code: error.code, mayHaveArrived: mayHaveArrived(error) };
      await this.#runLog.append({ level: 'warn', event: DISCORD_FAILED_EVENT, data });
      return 'NOT_SENT';
    }
    await this.#runLog.append({ level: 'info', event: DISCORD_SENT_EVENT, data: {} });
    return 'SENT';
  }

  /** Without `wait`, Discord says nothing about a message that it could not save. */
  #address(): string {
    const url = new URL(this.#options.webhookUrl);
    url.searchParams.set('wait', 'true');
    return url.href;
  }
}

function mayHaveArrived({ code, context }: InfrastructureError): boolean {
  return !REFUSED.test(code) && !(code === 'HTTP_NETWORK' && NEVER_LEFT.has(context.reason));
}
