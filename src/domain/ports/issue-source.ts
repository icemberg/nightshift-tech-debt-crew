import type { SonarIssue } from '../model/sonar-issue.ts';

/**
 * The open issues of the allowed rules in the configured SonarQube project (adapter: SonarCloudIssueSource).
 *
 * - Errors: TransientError on a timeout, HTTP 429 or 5xx; PermanentError on rejected auth (401/403),
 *   an unknown project, or a response that fails schema validation.
 * - Idempotent: read only. A repeat call returns the issues as they are at that moment.
 * - Timeout: every HTTP request has the adapter's request timeout; paging stops at its page cap.
 */
export interface IssueSource {
  listOpenIssues(): Promise<readonly SonarIssue[]>;
}
