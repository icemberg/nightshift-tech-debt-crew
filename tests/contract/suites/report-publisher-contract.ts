import { describe, expect, it } from 'vitest';

import { summarizeNight } from '../../../src/domain/model/night-summary.ts';
import { nightSpend } from '../../../src/domain/policies/budget.ts';
import type { Report, ReportPublisher } from '../../../src/domain/ports/report-publisher.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

export interface ReportPublisherDriver {
  /** How many reports were actually delivered. */
  deliveries(): Promise<number>;
}

function reportFor(id: string): Report {
  return {
    id,
    summary: summarizeNight([], { recoveredCrashes: 0, spend: nightSpend([]) }),
    narrative: 'A quiet night: no issues were safe to fix.',
  };
}

export function reportPublisherContract(
  name: string,
  create: () => Promise<ContractSubject<ReportPublisher, ReportPublisherDriver>>,
): void {
  describe(`${name} meets the ReportPublisher contract`, () => {
    const subject = subjectPerTest(create);

    it('sends a report once per shift date', async () => {
      const { port, driver } = subject();

      expect(await port.publish(reportFor('2026-01-01'))).toBe('SENT');
      expect(await port.publish(reportFor('2026-01-01'))).toBe('ALREADY_SENT');
      expect(await driver.deliveries()).toBe(1);
    });

    it('sends the report of a new shift date', async () => {
      const { port, driver } = subject();
      await port.publish(reportFor('2026-01-01'));

      expect(await port.publish(reportFor('2026-01-02'))).toBe('SENT');
      expect(await driver.deliveries()).toBe(2);
    });
  });
}
