import type { SonarIssue } from '../../../src/domain/model/sonar-issue.ts';
import type { IssueSource } from '../../../src/domain/ports/issue-source.ts';
import { settle } from './settle.ts';

/** Serves the issues a test sets, or fails with the error a test sets. */
export class FakeIssueSource implements IssueSource {
  private issues: readonly SonarIssue[] = Object.freeze([]);
  private failure: Error | undefined;
  private callCount = 0;

  public listOpenIssues(): Promise<readonly SonarIssue[]> {
    return settle(() => {
      this.callCount += 1;
      if (this.failure !== undefined) {
        throw this.failure;
      }
      return this.issues;
    });
  }

  public setIssues(issues: readonly SonarIssue[]): void {
    this.issues = Object.freeze([...issues]);
  }

  /** Every later call rejects with this error, until it is set back to undefined. */
  public failWith(error: Error | undefined): void {
    this.failure = error;
  }

  public get calls(): number {
    return this.callCount;
  }
}
