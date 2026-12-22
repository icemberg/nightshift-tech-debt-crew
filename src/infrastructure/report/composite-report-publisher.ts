import { PermanentError } from '../../domain/errors.ts';
import type {
  PublishOutcome,
  Report,
  ReportPublisher,
} from '../../domain/ports/report-publisher.ts';

/**
 * Sends the report to several places, one after the other. One that fails does not keep the others from theirs; its
 * error is thrown at the end. Each place knows by itself whether it has the report already.
 */
export class CompositeReportPublisher implements ReportPublisher {
  readonly #publishers: readonly ReportPublisher[];

  public constructor(publishers: readonly ReportPublisher[]) {
    this.#publishers = publishers;
  }

  public async publish(report: Report): Promise<PublishOutcome> {
    const outcomes: PublishOutcome[] = [];
    const errors: unknown[] = [];
    for (const publisher of this.#publishers) {
      try {
        outcomes.push(await publisher.publish(report));
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw errors.length === 1 ? errors[0] : together(errors);
    }
    return outcomes.includes('SENT') ? 'SENT' : 'ALREADY_SENT';
  }
}

function together(errors: readonly unknown[]): PermanentError {
  const messages = errors.map((error) => (error instanceof Error ? error.message : String(error)));
  return new PermanentError('REPORT_WRITE_FAILED', messages.join('; '), {
    cause: new AggregateError(errors),
  });
}
