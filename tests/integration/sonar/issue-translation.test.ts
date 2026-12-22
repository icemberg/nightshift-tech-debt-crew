import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import type { SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import { safeIssuePolicy } from '../../../src/domain/policies/issue-specification.ts';
import {
  UNKNOWN_EFFORT_MINUTES,
  apiIssueSchema,
  effortMinutes,
  toSonarIssue,
} from '../../../src/infrastructure/sonar/issue-translation.ts';
import { SONAR_PROJECT, anApiIssue } from '../../support/sonar.ts';
import type { SonarApiIssue } from '../../support/stub-sonar-server.ts';

function translate(overrides: Partial<SonarApiIssue>): SonarIssue | undefined {
  return toSonarIssue(apiIssueSchema.parse(anApiIssue(overrides)), SONAR_PROJECT);
}

function impact(softwareQuality: string, severity = 'LOW'): NonNullable<SonarApiIssue['impacts']> {
  return [{ softwareQuality, severity }];
}

describe('the time of the last update', () => {
  it.each([
    ['2026-12-18T16:36:53+0000', '2026-12-18T16:36:53.000Z'],
    ['2026-12-18T16:36:53+0530', '2026-12-18T11:06:53.000Z'],
    ['yesterday', undefined],
    [undefined, undefined],
  ])('reads %j as %j', (updateDate, expected) => {
    expect(translate({ updateDate })?.updatedAt).toBe(expected);
  });
});

describe('severity', () => {
  it.each([
    ['INFO', 'INFO'],
    ['LOW', 'MINOR'],
    ['MEDIUM', 'MAJOR'],
    ['HIGH', 'CRITICAL'],
    ['BLOCKER', 'BLOCKER'],
  ])('reads an impact of %s as %s', (severity, expected) => {
    const issue = translate({ severity: undefined, impacts: impact('MAINTAINABILITY', severity) });

    expect(issue?.severity).toBe(expected);
  });

  it.each([
    ['MINOR', 'MEDIUM', 'MAJOR'],
    ['CRITICAL', 'LOW', 'CRITICAL'],
  ])('takes the higher of %s and an impact of %s', (severity, impactSeverity, expected) => {
    const issue = translate({ severity, impacts: impact('MAINTAINABILITY', impactSeverity) });

    expect(issue?.severity).toBe(expected);
  });

  it('takes the highest of several impacts', () => {
    const impacts = [...impact('SECURITY', 'LOW'), ...impact('RELIABILITY', 'HIGH')];

    expect(translate({ severity: 'INFO', impacts })?.severity).toBe('CRITICAL');
  });

  it('uses the older field alone when there are no impacts', () => {
    expect(translate({ severity: 'MINOR', impacts: [] })?.severity).toBe('MINOR');
  });

  it('reads an issue with no severity and no impacts as BLOCKER, which the policy rejects', () => {
    const issue = translate({ severity: undefined, impacts: [] });
    const policy = safeIssuePolicy({
      allowedRules: [issue!.rule],
      allowedTypes: ['CODE_SMELL'],
      maxSeverity: 'CRITICAL',
      maxEffortMinutes: 100_000,
      excludedPaths: [],
    });

    expect(issue?.severity).toBe('BLOCKER');
    expect(policy.isSatisfiedBy(issue!)).toBe(false);
    expect(policy.isSatisfiedBy({ ...issue!, severity: 'CRITICAL' })).toBe(true);
  });
});

describe('type', () => {
  it.each(['SECURITY', 'RELIABILITY', 'MAINTAINABILITY'])(
    'keeps the type SonarQube gives, whatever an impact on %s suggests',
    (quality) => {
      expect(translate({ type: 'CODE_SMELL', impacts: impact(quality) })?.type).toBe('CODE_SMELL');
    },
  );

  it.each([
    [['SECURITY', 'RELIABILITY'], 'VULNERABILITY'],
    [['MAINTAINABILITY', 'RELIABILITY'], 'BUG'],
    [['MAINTAINABILITY'], 'CODE_SMELL'],
  ])('derives a missing type from impacts on %j as %s', (qualities, expected) => {
    const impacts = qualities.flatMap((quality) => impact(quality));

    expect(translate({ type: undefined, impacts })?.type).toBe(expected);
  });

  it.each([
    ['neither a type nor impacts', { type: undefined }],
    ['a type nobody knows', { type: 'SMELL' }],
    ['a severity nobody knows', { severity: 'HIGH' }],
    ['an impact nobody knows', { impacts: impact('MAINTAINABILITY', 'MAJOR') }],
  ])('refuses an issue with %s', (_label, overrides: Partial<SonarApiIssue>) => {
    expect(apiIssueSchema.safeParse(anApiIssue(overrides)).success).toBe(false);
  });
});

describe('security impact', () => {
  it.each([
    [[], false],
    [['MAINTAINABILITY', 'RELIABILITY'], false],
    [['SECURITY'], true],
    [['MAINTAINABILITY', 'SECURITY', 'RELIABILITY'], true],
  ])('reads impacts on %j as %s', (qualities, expected) => {
    const impacts = qualities.flatMap((quality) => impact(quality));

    expect(translate({ impacts })?.hasSecurityImpact).toBe(expected);
  });

  it.each(['INFO', 'BLOCKER'])('counts an impact of severity %s', (severity) => {
    const issue = translate({ type: 'BUG', impacts: impact('SECURITY', severity) });

    expect(issue).toMatchObject({ type: 'BUG', hasSecurityImpact: true });
  });
});

describe('effort', () => {
  it.each([
    ['5min', 5],
    ['0min', 0],
    ['1h', 60],
    ['1h30min', 90],
    ['2d', 960],
    ['1d4h5min', 725],
  ])('reads %s as %i minutes', (effort, expected) => {
    expect(effortMinutes(effort)).toBe(expected);
  });

  it.each([undefined, '', '5', 'min', '30min1h', '-5min', '1.5h'])(
    'reads %j as unknown, which the policy rejects',
    (effort) => {
      const issue = translate({ effort, severity: 'MINOR' });
      const policy = safeIssuePolicy({
        allowedRules: ['java:S1118'],
        allowedTypes: ['CODE_SMELL'],
        maxSeverity: 'CRITICAL',
        maxEffortMinutes: 100_000,
        excludedPaths: [],
      });

      expect(issue?.effortMinutes).toBe(UNKNOWN_EFFORT_MINUTES);
      expect(policy.isSatisfiedBy(issue!)).toBe(false);
    },
  );
});

describe('file', () => {
  it('is the path inside the repository', () => {
    expect(translate({})?.component).toBe('src/main/java/App.java');
  });

  it('makes an issue on the project itself disappear', () => {
    expect(translate({ component: SONAR_PROJECT })).toBeUndefined();
  });

  it.each(['other:src/App.java', `${SONAR_PROJECT}-2:src/App.java`, 'src/App.java'])(
    'refuses %s, which is not of this project',
    (component) => {
      expect(() => translate({ component })).toThrow(PermanentError);
    },
  );
});
