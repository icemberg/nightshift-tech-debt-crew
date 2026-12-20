import type { ToolExecutionContext } from '@future-agi/omega-core';
import { z } from 'zod';

import { untrustedBlock } from '../../domain/policies/untrusted-text.ts';

const targetSchema = z.object({ taskKey: z.string().min(1), attempt: z.int().positive() });

/** The task and the attempt a run works on. Code stores them with the run, so no model can choose them. */
export type RunTarget = z.infer<typeof targetSchema>;

export function runTarget(context: ToolExecutionContext): RunTarget {
  return targetSchema.parse(context.metadata);
}

/** A field that holds outside text in its labelled block, or no field when there is no text. */
export function quotedReason(
  reason: string | undefined,
  maxChars: number,
): { readonly reason?: string } {
  return reason === undefined ? {} : { reason: untrustedBlock('reason', reason, maxChars) };
}
