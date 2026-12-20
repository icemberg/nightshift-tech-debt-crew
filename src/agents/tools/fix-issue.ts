import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { FixIssue } from '../../application/use-cases/fix-issue.ts';
import { quotedReason, runTarget } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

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
        const { outcome, status, reason } = await useCase.execute({ key, brief, attempt });
        return { outcome, status, ...quotedReason(reason, maxChars) };
      }),
  });
}
