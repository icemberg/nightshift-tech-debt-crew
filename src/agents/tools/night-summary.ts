import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { BuildNightSummary } from '../../application/use-cases/build-night-summary.ts';
import { quotedReason } from './run-target.ts';
import type { ToolErrors } from './tool-errors.ts';

export function nightSummaryTool(
  useCase: BuildNightSummary,
  errors: ToolErrors,
  maxChars: number,
): ToolDefinition {
  return tool({
    name: 'night_summary',
    description: 'Gives the numbers of the night and the issues that need a person.',
    schema: z.strictObject({}),
    execute: () =>
      errors.guard(async () => {
        const summary = await useCase.execute();
        return {
          totalTasks: summary.totalTasks,
          countsByStatus: { ...summary.countsByStatus },
          recoveredCrashes: summary.recoveredCrashes,
          spend: { ...summary.spend },
          needsHuman: summary.needsHuman.map(({ key, reason }) => ({
            key,
            ...quotedReason(reason, maxChars),
          })),
        };
      }),
  });
}
