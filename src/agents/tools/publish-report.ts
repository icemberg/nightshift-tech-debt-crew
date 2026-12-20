import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { PublishReport } from '../../application/use-cases/publish-report.ts';
import type { ToolErrors } from './tool-errors.ts';

/** `night` comes from the shift: the model cannot choose which night a report is for. */
export function publishReportTool(
  useCase: PublishReport,
  errors: ToolErrors,
  night: string,
): ToolDefinition {
  return tool({
    name: 'publish_report',
    description: 'Publishes the morning report. The crew adds the numbers itself.',
    schema: z.strictObject({
      narrative: z.string().trim().min(1).max(4_000).describe('The text of the report.'),
    }),
    execute: ({ narrative }) =>
      errors.guard(async () => {
        const { outcome } = await useCase.execute({ shiftDate: night, narrative });
        return { outcome };
      }),
  });
}
