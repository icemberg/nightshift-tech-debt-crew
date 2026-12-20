import type { SonarIssue } from '../model/sonar-issue.ts';

/**
 * What a prompt says about an issue, as JSON. The message goes last: it is the only long field, so it is
 * the one a cut shortens. It is untrusted text, so it belongs in an `untrustedBlock`.
 */
export function issueFacts(issue: SonarIssue): string {
  const { rule, type, severity, cleanCodeAttribute, component: file, line, message } = issue;
  return JSON.stringify({ rule, type, severity, cleanCodeAttribute, file, line, message }, null, 2);
}
