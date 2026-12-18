import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import type {
  PullRequestDraft,
  PullRequestHost,
} from '../../../src/domain/ports/pull-request-host.ts';
import { rejectionOf, subjectPerTest, type ContractSubject } from './contract.ts';

export interface PullRequestHostDriver {
  /** Makes the pull request unmergeable, as a conflicting change to its base would. */
  conflict(pr: number): Promise<void>;
  /** How many pull requests the branch has, in any state. */
  pullRequestCount(branch: string): Promise<number>;
}

const DRAFT: PullRequestDraft = {
  branch: 'nightshift/AX-1',
  base: 'main',
  title: 'fix: add a private constructor (AX-1)',
  body: 'Fixes java:S1118 in App.java.',
};

export function pullRequestHostContract(
  name: string,
  create: () => Promise<ContractSubject<PullRequestHost, PullRequestHostDriver>>,
): void {
  describe(`${name} meets the PullRequestHost contract`, () => {
    const subject = subjectPerTest(create);

    async function expectRefusal(promise: Promise<unknown>, code: string): Promise<void> {
      const error = await rejectionOf(promise);
      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code });
    }

    it('opens one pull request when run twice for a branch', async () => {
      const { port, driver } = subject();

      const first = await port.findOrOpen(DRAFT);
      const second = await port.findOrOpen(DRAFT);

      expect(second).toEqual(first);
      expect(first.state).toBe('OPEN');
      expect(await driver.pullRequestCount(DRAFT.branch)).toBe(1);
    });

    it('opens a new pull request once the old one is closed', async () => {
      const { port, driver } = subject();
      const first = await port.findOrOpen(DRAFT);
      await port.close(first.number, 'Superseded by a new attempt.');

      const second = await port.findOrOpen(DRAFT);

      expect(second.number).not.toBe(first.number);
      expect(await driver.pullRequestCount(DRAFT.branch)).toBe(2);
    });

    it('merges once when run twice', async () => {
      const { port } = subject();
      const pr = await port.findOrOpen(DRAFT);

      await port.merge(pr.number);

      await expect(port.merge(pr.number)).resolves.toBeUndefined();
    });

    it('refuses to merge a pull request with conflicts', async () => {
      const { port, driver } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await driver.conflict(pr.number);

      await expectRefusal(port.merge(pr.number), 'MERGE_CONFLICT');
    });

    it('closes once when run twice', async () => {
      const { port } = subject();
      const pr = await port.findOrOpen(DRAFT);

      await port.close(pr.number, 'Gate failed twice.');

      await expect(port.close(pr.number, 'Gate failed twice.')).resolves.toBeUndefined();
    });

    it('refuses to merge a closed pull request', async () => {
      const { port } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await port.close(pr.number, 'Gate failed twice.');

      await expectRefusal(port.merge(pr.number), 'PR_CLOSED');
    });

    it('refuses to close a merged pull request', async () => {
      const { port } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await port.merge(pr.number);

      await expectRefusal(port.close(pr.number, 'too late'), 'PR_MERGED');
    });
  });
}
