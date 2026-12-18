import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { toSonarIssue } from '../../src/infrastructure/sonar/issue-translation.ts';
import { issuePageSchema } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { readText } from '../support/harness-fs.ts';

// Recorded real responses (tests/support/fixtures/sonar/README.md) must match our schemas.

const RECORDED_PROJECT = 'icemberg_nightshift-tech-debt-crew';

function recorded(name: string): unknown {
  const url = new URL(`../support/fixtures/sonar/${name}`, import.meta.url);
  return JSON.parse(readText(fileURLToPath(url)));
}

describe('recorded SonarQube Cloud responses', () => {
  it('api/issues/search parses and translates into domain issues', () => {
    const page = issuePageSchema.parse(recorded('issues-search.json'));
    const issues = page.issues.map((issue) => toSonarIssue(issue, RECORDED_PROJECT));

    expect(page.paging.total).toBe(7);
    expect(issues.at(0)).toEqual({
      key: 'AX-recorded-1',
      rule: 'typescript:S7737',
      type: 'CODE_SMELL',
      // MINOR in the older field, MEDIUM in the impacts: the higher one counts.
      severity: 'MAJOR',
      component: 'tests/support/use-case-world.ts',
      line: 53,
      message: 'Do not use an object literal as default for parameter `files`.',
      effortMinutes: 5,
      cleanCodeAttribute: 'CLEAR',
    });
    expect(issues.map((issue) => [issue?.type, issue?.severity, issue?.line])).toEqual([
      ['CODE_SMELL', 'MAJOR', 53],
      ['CODE_SMELL', 'BLOCKER', undefined],
      ['BUG', 'CRITICAL', undefined],
      ['VULNERABILITY', 'CRITICAL', undefined],
    ]);
  });
});
