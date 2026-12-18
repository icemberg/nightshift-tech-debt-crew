import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { untrustedBlock } from '../../domain/policies/untrusted-text.ts';
import type { FixRequest } from '../../domain/ports/code-fixer.ts';

/** The prompt for one fix: the fixed instructions first, then every outside text in its own block. */
export function fixPrompt(instructions: string, request: FixRequest, maxChars: number): string {
  const { task, brief, feedback } = request;
  const parts = [
    instructions.trim(),
    untrustedBlock('issue', issueFacts(task.issue), maxChars),
    untrustedBlock('brief', brief, maxChars),
    ...(feedback === undefined ? [] : [untrustedBlock('feedback', feedback, maxChars)]),
  ];
  return `${parts.join('\n\n')}\n`;
}

/** The message goes last: it is the only long field, so it is the one a cut shortens. */
function issueFacts(issue: SonarIssue): string {
  const { rule, type, severity, cleanCodeAttribute, component: file, line, message } = issue;
  return JSON.stringify({ rule, type, severity, cleanCodeAttribute, file, line, message }, null, 2);
}
