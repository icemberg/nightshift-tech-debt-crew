import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { VerifyFix } from '../../application/use-cases/verify-fix.ts';
import { quotedReason, runTarget } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

export function verifyFixTool(
  useCase: VerifyFix,
  errors: ToolErrors,
  maxChars: number,
): ToolDefinition {
  return tool({
    name: 'verify_fix',
    description:
      'Runs the tests and the quality gate for the issue of this run and gives its status, with the reason of a failure.',
    schema: z.strictObject({}),
    execute: (_input, context) =>
      errors.guard(async () => {
        const { status, reason } = await useCase.execute({ key: runTarget(context).taskKey });
        return { status, ...quotedReason(reason, maxChars) };
      }),
  });
}
