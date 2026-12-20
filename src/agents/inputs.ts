import type { FixTaskState } from '../domain/model/fix-task.ts';
import { issueFacts } from '../domain/policies/issue-facts.ts';
import { untrustedBlock } from '../domain/policies/untrusted-text.ts';

// The part of a prompt that changes per run. It is sent after the fixed instructions, and every text from
// outside, or from another model, is in a labelled block.

export const SCOUT_INPUT =
  'Choose the issues to fix now, best first, and queue each one with a brief.';

/** `why` is a fixed text of the shift that says why it ended. */
export function reporterInput(why: string): string {
  return `The shift is over, because ${why}. Write and publish the morning report.`;
}

/** The task of the Fixer. `diagnosis` is what the Verifier said when it handed the task back. */
export function fixerInput(
  task: FixTaskState,
  diagnosis: string | undefined,
  maxChars: number,
): string {
  return [
    'Write the brief for this issue, then run one fix attempt.',
    untrustedBlock('issue', issueFacts(task.issue), maxChars),
    ...optionalBlock('brief', task.brief, maxChars),
    ...optionalBlock('feedback', task.lastFeedback, maxChars),
    ...optionalBlock('diagnosis', diagnosis, maxChars),
  ].join('\n\n');
}

export function verifierInput(task: FixTaskState, maxChars: number): string {
  return [
    'Verify the fix of this issue and decide what happens next.',
    untrustedBlock('issue', issueFacts(task.issue), maxChars),
  ].join('\n\n');
}

function optionalBlock(
  label: string,
  text: string | undefined,
  maxChars: number,
): readonly string[] {
  return text === undefined ? [] : [untrustedBlock(label, text, maxChars)];
}
