import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { QueueTask } from '../../application/use-cases/queue-task.ts';
import type { CandidateBoard } from '../candidate-board.ts';
import type { ToolErrors } from './tool-errors.ts';

export function queueTaskTool(
  useCase: QueueTask,
  board: CandidateBoard,
  errors: ToolErrors,
): ToolDefinition {
  return tool({
    name: 'queue_task',
    description:
      'Queues one candidate with a short fix brief. The crew works in the order of the calls.',
    schema: z.strictObject({
      key: z.string().min(1).max(100).describe('The key of a candidate, exactly as listed.'),
      brief: z
        .string()
        .trim()
        .min(1)
        .max(2_000)
        .describe('What to change and why, in a few lines.'),
    }),
    execute: ({ key, brief }) =>
      errors.guard(async () => {
        const { outcome } = await useCase.execute({ key, brief, candidates: board.issues });
        return { outcome };
      }),
  });
}
