import { describe, expect, it } from 'vitest';

import type { Service, ServiceHealth } from '../../../src/domain/ports/service-health.ts';
import { subjectPerTest, type ContractOptions, type ContractSubject } from './contract.ts';

export interface ServiceHealthDriver {
  /** These do not answer any more. */
  breakDown(...services: Service[]): Promise<void>;
}

export function serviceHealthContract(
  name: string,
  create: () => Promise<ContractSubject<ServiceHealth, ServiceHealthDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the ServiceHealth contract`, options, () => {
    const subject = subjectPerTest(create);

    it('names no service when all answer', async () => {
      expect(await subject().port.down()).toEqual([]);
    });

    it('names each service that does not answer, however often it is asked', async () => {
      const { port, driver } = subject();
      await driver.breakDown('sonarqube', 'docker');

      expect(await port.down()).toEqual(['sonarqube', 'docker']);
      expect(await port.down()).toEqual(['sonarqube', 'docker']);
    });
  });
}
