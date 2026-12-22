import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { FixIssue, FixIssueResult } from '../../application/use-cases/fix-issue.ts';
import { untrustedBlock } from '../../domain/policies/untrusted-text.ts';
import { quotedReason, runTarget } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

/** What Tirion changed and said, as data in a block of its own. Only for a commit of this very call. */
function quotedFix(
  { outcome, changedFiles, summary }: FixIssueResult,
  maxChars: number,
): { readonly fix?: string } {
  const facts = JSON.stringify({ changedFiles, summary }, null, 2);
  return outcome === 'COMMITTED' ? { fix: untrustedBlock('fix', facts, maxChars) } : {};
}

export function fixIssueTool(
  useCase: FixIssue,
  errors: ToolErrors,
  maxChars: number,
): ToolDefinition {
  return tool({
    name: 'fix_issue',
    description: 'Runs one fix attempt for the issue of this run and says how it ended.',
    schema: z.strictObject({
      brief: z.string().trim().min(1).max(4_000).describe('The task for the coding agent.'),
    }),
    execute: ({ brief }, context) =>
      errors.guard(async () => {
        const { taskKey: key, attempt } = runTarget(context);
        const result = await useCase.execute({ key, brief, attempt });
        const { outcome, status, reason } = result;
        return {
          outcome,
          status,
          ...quotedReason(reason, maxChars),
          ...quotedFix(result, maxChars),
        };
      }),
  });
}
