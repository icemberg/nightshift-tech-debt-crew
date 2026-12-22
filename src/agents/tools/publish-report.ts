import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { PublishReport } from '../../application/use-cases/publish-report.ts';
import { MAX_NARRATIVE_CHARS, PLAIN_NARRATIVE } from '../../domain/policies/narrative.ts';
import type { ToolErrors } from './tool-errors.ts';

const NARRATIVE_RULE =
  'no digits, no slashes, no file names, and a dot only at the end of a sentence';

/** `night` comes from the shift: the model cannot choose which night a report is for. */
export function publishReportTool(
  useCase: PublishReport,
  errors: ToolErrors,
  night: string,
): ToolDefinition {
  return tool({
    name: 'publish_report',
    description: 'Publishes the morning report. The crew adds every number, name and place itself.',
    schema: z.strictObject({
      narrative: z
        .string()
        .trim()
        .min(1)
        .max(MAX_NARRATIVE_CHARS)
        .regex(PLAIN_NARRATIVE, NARRATIVE_RULE)
        .describe(`The text of the report: ${NARRATIVE_RULE}.`),
    }),
    execute: ({ narrative }) =>
      errors.guard(async () => {
        const { outcome } = await useCase.execute({ shiftDate: night, narrative });
        return { outcome };
      }),
  });
}
