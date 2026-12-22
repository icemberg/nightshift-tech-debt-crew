import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  pullRequestText,
  pullRequestTitle,
  type PullRequestFacts,
} from '../../../src/domain/policies/pull-request-text.ts';
import { changedFile, hunk } from '../../support/diff.ts';
import { anIssue } from '../../support/domain.ts';
import { readText } from '../../support/harness-fs.ts';
import { nightPullRequest } from '../../support/night-fixture.ts';

const PROJECT = { baseUrl: 'https://sonarcloud.io', projectKey: 'icemberg_jfreechart' };
const DESCRIPTION = {
  change: 'compare the sizes with Double.compare',
  risk: 'With < and > a NaN size counts as equal to every other size, so sorting tick units can go wrong.',
  summary: 'The chain of comparisons in compareTo is now one call of Double.compare.',
  behaviourChange: 'NaN now sorts after every other size.',
};

function golden(name: string): string {
  const path = new URL(`../../support/fixtures/pull-requests/${name}.md`, import.meta.url);
  return readText(fileURLToPath(path));
}

function factsOf(pr: number, extra: Partial<PullRequestFacts> = {}): PullRequestFacts {
  const { task, diff } = nightPullRequest(pr);
  return { issue: task.issue, diff, project: PROJECT, ...extra };
}

describe('pullRequestText on the real issues of 2026-12-21', () => {
  it.each<[string, PullRequestFacts]>([
    ['S9148', factsOf(16, { description: DESCRIPTION })],
    ['S9363', factsOf(8, { changesExpectedValues: true })],
    ['S5254', factsOf(24)],
  ])('writes the golden text of %s', (name, facts) => {
    const { title, body } = pullRequestText(facts);

    expect(`${title}\n\n${body}\n`).toBe(golden(name));
  });
});

describe('pullRequestTitle', () => {
  const titleOf = (message: string, component = 'src/App.java', change?: string): string =>
    pullRequestTitle(
      anIssue({ message, component }),
      change === undefined ? undefined : { ...DESCRIPTION, change },
    );

  it.each([
    ['Remove this unused "x" variable.', 'fix(App): remove this unused x variable [java:S1118]'],
    ['NPE: "y" is nullable here', 'fix(App): NPE [java:S1118]'],
    ['', 'fix(App): resolve the issue [java:S1118]'],
    ['@admin <b>! \u202e', 'fix(App): admin b [java:S1118]'],
  ])('takes the first clause of %j', (message, title) => {
    expect(titleOf(message)).toBe(title);
  });

  it('takes the change the Fixer described, cut to 60 plain characters', () => {
    const title = titleOf('Ignored.', 'src/App.java', `@admin ${'very long words '.repeat(20)}`);

    expect(title).toMatch(/^fix\(App\): admin very long .*\.\.\. \[java:S1118\]$/);
    expect(title.length).toBeLessThanOrEqual('fix(App):  [java:S1118]'.length + 60);
  });

  it.each(['src/`@x` [y](z).java', '', '/'])('leaves out the file name %j', (component) => {
    expect(titleOf('Fix this.', component)).toBe('fix: fix this [java:S1118]');
  });
});

describe('the body of pullRequestText', () => {
  it('names deleted lines and at most ten places', () => {
    const hunks = Array.from({ length: 12 }, (_, n) => hunk(n * 10 + 5, 2, n * 10 + 4, 0));
    const diff = { files: [changedFile('src/A.java', { hunks })] };

    const { body } = pullRequestText({ issue: anIssue(), diff, project: PROJECT });

    expect(body).toContain('- `src/A.java:4` (lines removed)');
    expect(body.match(/^- `src\/A\.java/gm)).toHaveLength(10);
    expect(body).toContain('- and 2 more places');
  });

  it('names a file without hunks, such as a renamed one', () => {
    const diff = { files: [changedFile('src/B.java', { previousPath: 'src/A.java' })] };

    const { body } = pullRequestText({ issue: anIssue(), diff, project: PROJECT });

    expect(body).toContain('- `src/B.java`');
  });

  it('makes the address of the issue from encoded parts', () => {
    const project = { ...PROJECT, projectKey: 'a&b) [x' };

    const { body } = pullRequestText({ issue: anIssue(), diff: { files: [] }, project });

    expect(body).toContain('(https://sonarcloud.io/project/issues?id=a%26b%29+%5Bx&open=AX-1)');
  });
});
