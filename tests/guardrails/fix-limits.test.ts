import { describe, expect, it } from 'vitest';

import { FixLimitsExceededError } from '../../src/domain/errors.ts';
import {
  FixLimits,
  type ChangedFile,
  type FixLimitRule,
} from '../../src/domain/policies/fix-limits.ts';

const limits = new FixLimits({ maxFiles: 3, maxLines: 50, excludedPaths: ['src/generated'] });

function change(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path,
    status: 'modified',
    kind: 'regular',
    linesAdded: 1,
    linesDeleted: 0,
    addedLines: [],
    removedLines: [],
    hunks: [],
    binary: false,
    ...extra,
  };
}

function rulesFor(files: readonly ChangedFile[]): readonly FixLimitRule[] {
  return limits.check({ files }).map((violation) => violation.rule);
}

describe('FixLimits refuses forbidden paths', () => {
  it.each([
    'pom.xml',
    'module/pom.xml',
    'POM.XML',
    'module\\pom.xml',
    'src/../pom.xml',
    'mvnw',
    'mvnw.cmd',
    '.mvn/wrapper/maven-wrapper.properties',
    '.github/workflows/ci.yml',
    '.github\\workflows\\ci.yml',
    'src/../.github/dependabot.yml',
    '.gitlab-ci.yml',
    'Jenkinsfile',
    '.git/config',
    '.gitmodules',
    '.gitignore',
    'src/main/resources/.gitignore',
    '.gitattributes',
    'docs/.GITATTRIBUTES',
    '.env',
    'config/.env.local',
    '.ENV.production',
    'sonar-project.properties',
    'module/sonar-project.properties',
    'SONAR-PROJECT.PROPERTIES',
    '.sonarcloud.properties',
    'module\\.sonarcloud.properties',
  ])('refuses %j', (path) => {
    expect(rulesFor([change(path)])).toEqual(['FORBIDDEN_PATH']);
  });
});

describe('FixLimits refuses paths outside the repository', () => {
  it.each(['../x', 'a/../../x', '/etc/passwd', 'C:\\x', '\\\\server\\share\\x'])(
    'refuses %j',
    (path) => {
      expect(rulesFor([change(path)])).toEqual(['OUTSIDE_REPO']);
    },
  );
});

describe('FixLimits refuses excluded paths', () => {
  it.each(['src/generated/A.java', 'SRC\\Generated\\B.java'])('refuses %j', (path) => {
    expect(rulesFor([change(path)])).toEqual(['EXCLUDED_PATH']);
  });
});

describe('FixLimits refuses renames and binaries', () => {
  it('refuses a rename out of a forbidden path', () => {
    const rename = change('src/main/java/Pom.java', { previousPath: 'pom.xml' });

    expect(rulesFor([rename])).toEqual(['FORBIDDEN_PATH']);
  });

  it('refuses a rename to outside the repository', () => {
    const rename = change('../App.java', { previousPath: 'src/App.java' });

    expect(rulesFor([rename])).toEqual(['OUTSIDE_REPO']);
  });

  it('refuses a binary file', () => {
    expect(rulesFor([change('src/main/resources/logo.png', { binary: true })])).toEqual([
      'BINARY_FILE',
    ]);
  });
});

describe('FixLimits refuses fixes that are too big', () => {
  it('refuses more files than the limit', () => {
    const files = ['A', 'B', 'C', 'D'].map((name) => change(`src/${name}.java`));

    expect(rulesFor(files)).toEqual(['TOO_MANY_FILES']);
  });

  it('refuses more lines than the limit, counting added and deleted', () => {
    expect(rulesFor([change('src/A.java', { linesAdded: 30, linesDeleted: 21 })])).toEqual([
      'TOO_MANY_LINES',
    ]);
  });
});

describe('FixLimits accepts fixes within the limits', () => {
  const atTheLimits = [
    change('src/A.java', { linesAdded: 20, linesDeleted: 10 }),
    change('src/B.java', { linesAdded: 10 }),
    change('src/generated-docs/C.java', { linesAdded: 10 }),
  ];

  it('accepts a diff exactly at the limits', () => {
    expect(limits.check({ files: atTheLimits })).toEqual([]);
    expect(() => {
      limits.assertWithin({ files: atTheLimits });
    }).not.toThrow();
  });

  it.each([
    'src/main/java/EnvironmentConfig.java',
    'docs/github.md',
    'src/pom.xml.txt',
    'docs/sonar-project.properties.md',
  ])('accepts %j, which only looks like a forbidden path', (path) => {
    expect(rulesFor([change(path)])).toEqual([]);
  });
});

describe('FixLimits.assertWithin', () => {
  it('reports every violation together', () => {
    const files = [
      change('pom.xml', { linesAdded: 40 }),
      change('../x'),
      change('logo.png', { binary: true }),
      change('src/generated/A.java', { linesAdded: 20 }),
    ];

    let caught: unknown;
    try {
      limits.assertWithin({ files });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FixLimitsExceededError);
    expect((caught as FixLimitsExceededError).violations.map((v) => v.rule)).toEqual([
      'TOO_MANY_FILES',
      'TOO_MANY_LINES',
      'FORBIDDEN_PATH',
      'OUTSIDE_REPO',
      'BINARY_FILE',
      'EXCLUDED_PATH',
    ]);
  });

  it('does not change its limits when the options passed in change', () => {
    const excludedPaths = ['legacy'];
    const own = new FixLimits({ maxFiles: 3, maxLines: 50, excludedPaths });

    excludedPaths.push('src');

    expect(own.check({ files: [change('src/A.java')] })).toEqual([]);
  });
});
