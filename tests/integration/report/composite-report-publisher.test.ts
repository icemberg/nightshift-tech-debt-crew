import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import type {
  PublishOutcome,
  ReportPublisher,
} from '../../../src/domain/ports/report-publisher.ts';
import { CompositeReportPublisher } from '../../../src/infrastructure/report/composite-report-publisher.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { reportOf } from '../../support/report.ts';

const failure = (name: string) => new PermanentError('REPORT_WRITE_FAILED', `${name} failed`);

function places(...answers: readonly (PublishOutcome | PermanentError)[]) {
  const asked: number[] = [];
  const publishers = answers.map((answer, index): ReportPublisher => ({
    publish: () => {
      asked.push(index);
      return answer instanceof PermanentError ? Promise.reject(answer) : Promise.resolve(answer);
    },
  }));
  return { asked, publisher: new CompositeReportPublisher(publishers) };
}

describe('CompositeReportPublisher', () => {
  it.each<[readonly PublishOutcome[], PublishOutcome]>([
    [['SENT', 'SENT', 'SENT'], 'SENT'],
    [['ALREADY_SENT', 'ALREADY_SENT', 'SENT'], 'SENT'],
    [['ALREADY_SENT', 'ALREADY_SENT', 'ALREADY_SENT'], 'ALREADY_SENT'],
    [['SENT', 'SENT', 'NOT_SENT'], 'SENT'],
    [['ALREADY_SENT', 'ALREADY_SENT', 'NOT_SENT'], 'ALREADY_SENT'],
  ])('asks each place once, in order, and turns %j into %s', async (answers, expected) => {
    const { asked, publisher } = places(...answers);

    expect(await publisher.publish(reportOf([]))).toBe(expected);
    expect(asked).toEqual([0, 1, 2]);
  });

  it('still asks the others when one fails, and then says so', async () => {
    const error = failure('markdown');
    const { asked, publisher } = places(error, 'SENT', 'SENT');

    expect(await rejectionOf(publisher.publish(reportOf([])))).toBe(error);
    expect(asked).toEqual([0, 1, 2]);
  });

  it('names every place that failed', async () => {
    const { publisher } = places(failure('markdown'), failure('html'), 'SENT');

    expect(await rejectionOf(publisher.publish(reportOf([])))).toMatchObject({
      name: 'PermanentError',
      code: 'REPORT_WRITE_FAILED',
      message: 'markdown failed; html failed',
    });
  });
});
