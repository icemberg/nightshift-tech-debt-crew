import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fileExists, readText } from '../../support/harness-fs.ts';
import {
  SAMPLE_JAVA_DIR,
  SAMPLE_JAVA_PROJECT_KEY,
  componentPath,
  loadSampleJavaIssues,
} from '../../support/sample-java.ts';

const issues = loadSampleJavaIssues();

describe('the sample-java fixture', () => {
  it('has the deliberate issues the e2e night fixes', () => {
    expect(issues.map((entry) => entry.issue.rule).sort()).toEqual([
      'java:S106',
      'java:S1118',
      'java:S1481',
    ]);
  });

  it.each(issues.map((entry) => [entry.issue.key, entry] as const))(
    'points %s at a real line of a real file',
    (_key, entry) => {
      const path = join(SAMPLE_JAVA_DIR, componentPath(entry.issue.component));

      expect(entry.issue.component.startsWith(`${SAMPLE_JAVA_PROJECT_KEY}:`)).toBe(true);
      expect(fileExists(path)).toBe(true);
      expect(
        readText(path)
          .split(/\r?\n/)
          .at(entry.issue.line - 1),
      ).toContain(entry.lineContains);
    },
  );

  it('has a Maven build and a JUnit 5 test', () => {
    expect(fileExists(join(SAMPLE_JAVA_DIR, 'pom.xml'))).toBe(true);
    const test = join(SAMPLE_JAVA_DIR, 'src/test/java/com/example/sample/TextUtilsTest.java');
    expect(readText(test)).toContain('@Test');
  });
});
