import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { EscalateTask } from '../../application/use-cases/escalate-task.ts';
import { runTarget } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

export function markNeedsHumanTool(useCase: EscalateTask, errors: ToolErrors): ToolDefinition {
  return tool({
    name: 'mark_needs_human',
    description: 'Hands the issue of this run to a person, with the reason.',
    schema: z.strictObject({
      reason: z
        .string()
        .trim()
        .min(1)
        .max(2_000)
        .describe('What failed and what the person must decide.'),
      disputesSonarQube: z
        .boolean()
        .describe('True when the reason says that SonarQube is wrong about this issue.'),
    }),
    execute: (input, context) =>
      errors.guard(async () => {
        const { status } = await useCase.execute({ key: runTarget(context).taskKey, ...input });
        return { status };
      }),
  });
}
