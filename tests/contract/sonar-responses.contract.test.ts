import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { componentSchema } from '../../src/infrastructure/setup/sonar-project-check.ts';
import { toSonarIssue } from '../../src/infrastructure/sonar/issue-translation.ts';
import { issuePageSchema } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import {
  projectStatusSchema,
  pullRequestListSchema,
} from '../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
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
      hasSecurityImpact: false,
      cleanCodeAttribute: 'CLEAR',
      updatedAt: '2026-12-18T16:36:53.000Z',
    });
    expect(issues.map((issue) => [issue?.type, issue?.severity, issue?.line])).toEqual([
      ['CODE_SMELL', 'MAJOR', 53],
      ['CODE_SMELL', 'BLOCKER', undefined],
      ['BUG', 'CRITICAL', undefined],
      ['VULNERABILITY', 'CRITICAL', undefined],
    ]);
    expect(issues.map((issue) => issue?.hasSecurityImpact)).toEqual([false, false, false, true]);
  });

  it('api/components/show names the project and its last analysis', () => {
    expect(componentSchema.parse(recorded('component-show.json'))).toEqual({
      component: { key: RECORDED_PROJECT, analysisDate: '2026-12-19T02:35:36+0000' },
    });
  });

  it('api/project_pull_requests/list names the gate status and the full commit id', () => {
    const { pullRequests } = pullRequestListSchema.parse(recorded('pull-requests-list.json'));

    expect(pullRequests).toEqual([
      {
        key: '9',
        status: { qualityGateStatus: 'OK' },
        commit: { sha: '994cf8e30628562284e6554a6c406feb22068ded' },
      },
      {
        key: '5',
        status: { qualityGateStatus: 'OK' },
        commit: { sha: 'b206537b74accfb543f7a9f33af5aba3028e13a7' },
      },
    ]);
  });

  it.each([
    ['project-status-passed.json', 'OK', []],
    ['project-status-failed.json', 'ERROR', ['new_security_hotspots_reviewed']],
  ])('api/qualitygates/project_status parses (%s)', (file, status, failed) => {
    const { projectStatus } = projectStatusSchema.parse(recorded(file));

    expect(projectStatus.status).toBe(status);
    expect(projectStatus.conditions).toHaveLength(4);
    expect(
      projectStatus.conditions
        .filter((condition) => condition.status === 'ERROR')
        .map((condition) => condition.metricKey),
    ).toEqual(failed);
  });
});
