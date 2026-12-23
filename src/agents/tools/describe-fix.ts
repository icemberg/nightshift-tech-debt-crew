import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { DescribeFix } from '../../application/use-cases/describe-fix.ts';
import {
  ABOUT_CHECKS,
  DESCRIPTION_LIMITS,
  PLAIN_CHANGE,
} from '../../domain/model/fix-description.ts';
import { runTarget } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

const CHANGE_RULE = "only letters, digits, spaces and .,()'_-";
const RISK_RULE =
  'only what can go wrong in the code because of the issue: nothing about tests, compiling, running or checks, which the crew does itself';

function textOfAtMost(maxChars: number): z.ZodString {
  return z.string().trim().min(1).max(maxChars);
}

export function describeFixTool(useCase: DescribeFix, errors: ToolErrors): ToolDefinition {
  return tool({
    name: 'describe_fix',
    description:
      'Describes the committed fix of this run for the person who reviews its pull request.',
    schema: z.strictObject({
      change: textOfAtMost(DESCRIPTION_LIMITS.change)
        .regex(PLAIN_CHANGE, CHANGE_RULE)
        .describe(`What changed, for the title: ${CHANGE_RULE}.`),
      risk: textOfAtMost(DESCRIPTION_LIMITS.risk)
        .refine((text) => !ABOUT_CHECKS.test(text), RISK_RULE)
        .describe(`What could go wrong before the fix: ${RISK_RULE}.`),
      summary: textOfAtMost(DESCRIPTION_LIMITS.summary).describe('What the fix does.'),
      behaviourChange: textOfAtMost(DESCRIPTION_LIMITS.behaviourChange)
        .optional()
        .describe('What the program now does differently. Leave it out when that is nothing.'),
    }),
    execute: (description, context) =>
      errors.guard(async () => {
        const { taskKey: key, attempt } = runTarget(context);
        const { outcome, status } = await useCase.execute({ key, attempt, description });
        return { outcome, status };
      }),
  });
}
