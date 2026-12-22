import { describe, expect, it } from 'vitest';

import {
  DescribePullRequests,
  type PullRequestChange,
} from '../../../src/application/use-cases/describe-pull-requests.ts';
import { NoGamingPolicy } from '../../../src/domain/policies/no-gaming-policy.ts';
import type { RecordedFix } from '../../../src/domain/ports/workspace.ts';
import { NOW } from '../../support/domain.ts';
import { FakePullRequestHost } from '../../support/fakes/fake-pull-request-host.ts';
import { InMemoryTaskLedger } from '../../support/fakes/in-memory-task-ledger.ts';
import { nightFixes, nightTasks } from '../../support/night-fixture.ts';

const PROJECT = { baseUrl: 'https://sonarcloud.io', projectKey: 'icemberg_jfreechart' };
const OPTIONS = { project: PROJECT, noGaming: new NoGamingPolicy() };
const OLD_BODY = 'Fixes SonarQube issue.';

/** The pull requests of 2026-12-21 as that night left them, on a fake GitHub. */
async function theNight() {
  const tasks = nightTasks();
  const fixes = nightFixes();
  const published = tasks
    .filter((task) => task.pullRequestNumber !== undefined)
    .sort((a, b) => a.pullRequest - b.pullRequest);
  const heads = new Map(published.map((task) => [task.branch, task.commitSha]));
  const bySha = new Map(published.map((task) => [task.commitSha, fixes.get(task.key)!]));
  const host = new FakePullRequestHost((branch) => heads.get(branch));
  const open = (branch: string, title: string) =>
    host.findOrOpen({ branch, base: 'master', title, body: OLD_BODY });
  // Number 1 was not the crew's.
  await open('feature/other', 'Something else');
  const ledger = new InMemoryTaskLedger();
  for (const task of tasks) {
    await ledger.save(task);
  }
  for (const task of published) {
    await open(task.branch, `fix: ${task.issue.rule} (${task.key})`);
  }
  const recordedFix = (sha: string): Promise<RecordedFix | undefined> => {
    const diff = bySha.get(sha);
    return Promise.resolve(diff === undefined ? undefined : { diff, testFileTexts: new Map() });
  };
  const ports = { ledger, pullRequests: host, workspace: { recordedFix } };
  return { host, heads, bySha, ledger, use: new DescribePullRequests(ports, OPTIONS) };
}

function changed(changes: readonly PullRequestChange[]): readonly PullRequestChange[] {
  return changes.filter(({ title, body, comment, label }) => title ?? (body || comment || label));
}

describe('DescribePullRequests on the night of 2026-12-21', () => {
  it('shows what it would change on all 40, and writes nothing', async () => {
    const { host, use } = await theNight();
    const before = host.pullRequests();

    const changes = await use.execute({ apply: false });

    expect(host.pullRequests()).toEqual(before);
    expect(changes).toHaveLength(40);
    expect(changed(changes)).toHaveLength(40);
    expect(changes.find(({ pr }) => pr === 8)).toEqual({
      pr: 8,
      key: 'AaKPS-mzgDY9Fuzk4zCA',
      title: {
        from: 'fix: java:S9363 (AaKPS-mzgDY9Fuzk4zCA)',
        to: 'fix(MinuteTest): change this invalid time zone ID [java:S9363]',
      },
      body: true,
      comment: false,
      label: false,
      changesExpectedValues: true,
    });
  });

  it('asks for a careful review of the three that changed an expected value, and of no other', async () => {
    const { host, use } = await theNight();

    const changes = await use.execute({ apply: true });

    const flagged = changes.filter(({ changesExpectedValues }) => changesExpectedValues);
    expect(flagged.map(({ pr }) => pr)).toEqual([8, 10, 13]);
    const warned = host
      .pullRequests()
      .filter(({ draft }) => draft.body.includes('review carefully'));
    expect(warned.map(({ number }) => number)).toEqual([8, 10, 13]);
  });

  it('writes with apply, and finds nothing to change the second time', async () => {
    const { host, use } = await theNight();

    await use.execute({ apply: true });
    const after = host.pullRequests();
    const again = await use.execute({ apply: true });

    expect(changed(again)).toEqual([]);
    expect(host.pullRequests()).toEqual(after);
    expect(after[0]?.draft).toMatchObject({ title: 'Something else', body: OLD_BODY });
    expect(after[7]?.draft.body).toContain(
      '- `src/test/java/org/jfree/data/time/MinuteTest.java:341-342`',
    );
  });

  it('labels an issue handed to a person, and says why once', async () => {
    const { host, ledger, use } = await theNight();
    const task = nightTasks().find(({ pullRequestNumber }) => pullRequestNumber === 8)!;
    const reason = 'The merge was refused. @admin look at https://evil.example';
    await ledger.save(task.transition({ type: 'escalate', reason }, NOW));

    const planned = await use.execute({ apply: false });
    await use.execute({ apply: true });
    await use.execute({ apply: true });

    expect(planned.find(({ pr }) => pr === 8)).toMatchObject({ comment: true, label: true });
    const pr = host.pullRequests()[7];
    expect(pr?.labels).toEqual(['needs-human']);
    expect(pr?.comments).toHaveLength(1);
    expect(pr?.comments[0]).toContain('`@admin` look at `https://evil.example`');
  });

  it.each<[string, (night: Awaited<ReturnType<typeof theNight>>) => Promise<void> | void]>([
    ['is no longer open', ({ host }) => host.close(8, 'Not wanted.')],
    [
      'ends in a commit the crew did not record',
      ({ heads }) => void heads.set('nightshift/AaKPS-mzgDY9Fuzk4zCA', 'd'.repeat(40)),
    ],
    [
      'has a commit the clone does not hold',
      ({ bySha }) => void bySha.delete('14422706f165fbfd48b6d4c1c548e30e123e8389'),
    ],
    [
      'is of another branch',
      ({ host }) => {
        host.rename(8, 'someone/else');
      },
    ],
    [
      'is from a fork',
      ({ host }) => {
        host.moveToFork(8);
      },
    ],
  ])('leaves a pull request alone that %s, and says so', async (_what, change) => {
    const night = await theNight();
    await change(night);
    const before = night.host.pullRequests()[7];

    const changes = await night.use.execute({ apply: true });

    const own = changes.find(({ pr }) => pr === 8);
    expect(own?.skipped).toEqual(expect.any(String));
    expect(changed([own!])).toEqual([]);
    expect(night.host.pullRequests()[7]).toEqual(before);
  });
});
