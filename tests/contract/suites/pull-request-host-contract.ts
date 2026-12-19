import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import type {
  PullRequestDraft,
  PullRequestHost,
} from '../../../src/domain/ports/pull-request-host.ts';
import {
  rejectionOf,
  subjectPerTest,
  type ContractOptions,
  type ContractSubject,
} from './contract.ts';

export interface PullRequestHostDriver {
  /** Makes the pull request unmergeable, as a conflicting change to its base would. */
  conflict(pr: number): Promise<void>;
  /** Makes the rules of the base branch refuse the merge, as a missing review would. */
  block(pr: number): Promise<void>;
  /** Makes the branch on the host point at this commit, as a push would. */
  push(branch: string, sha: string): Promise<void>;
  /** How many pull requests the branch has, in any state. */
  pullRequestCount(branch: string): Promise<number>;
}

const DRAFT: PullRequestDraft = {
  branch: 'nightshift/AX-1',
  base: 'main',
  title: 'fix: add a private constructor (AX-1)',
  body: 'Fixes java:S1118 in App.java.',
};

const VERIFIED = 'a'.repeat(40);
const PUSHED_LATER = 'b'.repeat(40);

export function pullRequestHostContract(
  name: string,
  create: () => Promise<ContractSubject<PullRequestHost, PullRequestHostDriver>>,
  options: ContractOptions = {},
): void {
  describe(`${name} meets the PullRequestHost contract`, options, () => {
    const subject = subjectPerTest(async () => {
      const created = await create();
      await created.driver.push(DRAFT.branch, VERIFIED);
      return created;
    });

    async function expectRefusal(promise: Promise<unknown>, code: string): Promise<void> {
      const error = await rejectionOf(promise);
      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code });
    }

    describe('findOpen', () => {
      it('finds the open pull request of a branch, whatever its base', async () => {
        const { port } = subject();
        const pr = await port.findOrOpen({ ...DRAFT, base: 'release' });

        expect(await port.findOpen(DRAFT.branch)).toEqual(pr);
      });

      it('finds nothing for a branch without one, and opens none', async () => {
        const { port, driver } = subject();

        expect(await port.findOpen(DRAFT.branch)).toBeUndefined();
        expect(await driver.pullRequestCount(DRAFT.branch)).toBe(0);
      });

      it('finds nothing for another branch', async () => {
        const { port } = subject();
        await port.findOrOpen(DRAFT);

        expect(await port.findOpen(`${DRAFT.branch}2`)).toBeUndefined();
      });

      it.each<[string, (port: PullRequestHost, pr: number) => Promise<void>]>([
        ['closed', (port, pr) => port.close(pr, 'Not wanted.')],
        ['merged', (port, pr) => port.merge(pr, VERIFIED)],
      ])('finds nothing once the pull request is %s', async (_state, end) => {
        const { port } = subject();
        const pr = await port.findOrOpen(DRAFT);
        await end(port, pr.number);

        expect(await port.findOpen(DRAFT.branch)).toBeUndefined();
      });
    });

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

      await port.merge(pr.number, VERIFIED);

      await expect(port.merge(pr.number, VERIFIED)).resolves.toBeUndefined();
    });

    it('refuses to merge a commit pushed after the verified one', async () => {
      const { port, driver } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await driver.push(DRAFT.branch, PUSHED_LATER);

      await expectRefusal(port.merge(pr.number, VERIFIED), 'HEAD_MOVED');

      expect((await port.findOrOpen(DRAFT)).number).toBe(pr.number);
    });

    it('refuses to merge when the rules of the base branch block it', async () => {
      const { port, driver } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await driver.block(pr.number);

      await expectRefusal(port.merge(pr.number, VERIFIED), 'MERGE_BLOCKED');
    });

    it('refuses to merge a pull request with conflicts', async () => {
      const { port, driver } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await driver.conflict(pr.number);

      await expectRefusal(port.merge(pr.number, VERIFIED), 'MERGE_CONFLICT');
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

      await expectRefusal(port.merge(pr.number, VERIFIED), 'PR_CLOSED');
    });

    it('refuses to close a merged pull request', async () => {
      const { port } = subject();
      const pr = await port.findOrOpen(DRAFT);
      await port.merge(pr.number, VERIFIED);

      await expectRefusal(port.close(pr.number, 'too late'), 'PR_MERGED');
    });
  });
}
