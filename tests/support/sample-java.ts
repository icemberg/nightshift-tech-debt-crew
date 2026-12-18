import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { readText } from './harness-fs.ts';
import type { SonarApiIssue } from './stub-sonar-server.ts';

/** The sample-java fixture: a tiny Maven project with known SonarQube issues. */
export const SAMPLE_JAVA_DIR = fileURLToPath(new URL('./fixtures/sample-java/', import.meta.url));

export const SAMPLE_JAVA_PROJECT_KEY = 'icemberg_sample-java';

const issueSchema = z.strictObject({
  key: z.string(),
  rule: z.string(),
  severity: z.string(),
  component: z.string(),
  line: z.int().positive(),
  message: z.string(),
  effort: z.string(),
  type: z.string(),
  status: z.string(),
});

const fileSchema = z.strictObject({
  issues: z.array(z.strictObject({ lineContains: z.string().min(1), issue: issueSchema })),
});

export interface SampleJavaIssue {
  /** Text the issue's line contains, so a test can prove the issue points at real code. */
  readonly lineContains: string;
  readonly issue: SonarApiIssue & { readonly line: number };
}

/** The fixture's issues, in the SonarQube API shape StubSonarServer serves. */
export function loadSampleJavaIssues(): readonly SampleJavaIssue[] {
  return fileSchema.parse(JSON.parse(readText(join(SAMPLE_JAVA_DIR, 'sonar-issues.json')))).issues;
}

/** The repository-relative path in a component key such as `<project>:src/App.java`. */
export function componentPath(component: string): string {
  return component.slice(component.indexOf(':') + 1);
}
