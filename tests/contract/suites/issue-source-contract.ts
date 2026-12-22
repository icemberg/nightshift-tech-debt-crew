import { describe, expect, it } from 'vitest';

import type { SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import type { IssueSource } from '../../../src/domain/ports/issue-source.ts';
import { anIssue } from '../../support/domain.ts';
import { subjectPerTest, type ContractSubject } from './contract.ts';

export interface IssueSourceDriver {
  /** Makes these the project's open issues. */
  seed(issues: readonly SonarIssue[]): Promise<void>;
}

const ISSUES: readonly SonarIssue[] = [
  anIssue({ key: 'AX-1', updatedAt: '2026-01-01T10:00:00.000Z' }),
  anIssue({
    key: 'AX-2',
    rule: 'java:S1481',
    message: 'Remove this unused "count" local variable.',
  }),
  anIssue({ key: 'AX-3', hasSecurityImpact: true }),
];

function byKey(issues: readonly SonarIssue[]): SonarIssue[] {
  return [...issues].sort((left, right) => left.key.localeCompare(right.key));
}

export function issueSourceContract(
  name: string,
  create: () => Promise<ContractSubject<IssueSource, IssueSourceDriver>>,
): void {
  describe(`${name} meets the IssueSource contract`, () => {
    const subject = subjectPerTest(create);

    it('returns the open issues of the project', async () => {
      const { port, driver } = subject();
      await driver.seed(ISSUES);

      expect(byKey(await port.listOpenIssues())).toEqual(byKey(ISSUES));
    });

    it('returns the same issues when asked again', async () => {
      const { port, driver } = subject();
      await driver.seed(ISSUES);

      const first = byKey(await port.listOpenIssues());

      expect(byKey(await port.listOpenIssues())).toEqual(first);
    });

    it('returns no issues for a clean project', async () => {
      const { port, driver } = subject();
      await driver.seed([]);

      expect(await port.listOpenIssues()).toEqual([]);
    });
  });
}
