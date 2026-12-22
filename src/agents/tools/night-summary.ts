import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import type { BuildNightSummary } from '../../application/use-cases/build-night-summary.ts';
import { handOverGroups, type HandOverGroup } from '../../domain/model/night-summary.ts';
import { untrustedBlock } from '../../domain/policies/untrusted-text.ts';
import type { ToolErrors } from './tool-errors.ts';

/** Enough to say what a group is about. The report itself lists every one. */
const MAX_REASONS = 5;

export function nightSummaryTool(
  useCase: BuildNightSummary,
  errors: ToolErrors,
  maxChars: number,
): ToolDefinition {
  return tool({
    name: 'night_summary',
    description: 'Gives the numbers of the night and the problems that need a person.',
    schema: z.strictObject({}),
    execute: () =>
      errors.guard(async () => {
        const { totalTasks, countsByStatus, recoveredCrashes, spend, times, needsHuman } =
          await useCase.execute();
        const { estimatedUsd, coveredUsd, billableUsd } = spend;
        const { lostScoutRounds = 0, waits = 0 } = times ?? {};
        return {
          totalTasks,
          countsByStatus: { ...countsByStatus },
          ...{ recoveredCrashes, lostScoutRounds, waits },
          spend: { estimatedUsd, coveredUsd, billableUsd },
          needsHuman: handOverGroups(needsHuman).map((group) => problemOf(group, maxChars)),
        };
      }),
  });
}

function problemOf({ rule, message, entries }: HandOverGroup, maxChars: number) {
  const reasons = entries.flatMap(({ reason }) => (reason === undefined ? [] : [reason]));
  return {
    rule,
    issues: entries.length,
    issue: untrustedBlock('issue', message, maxChars),
    reasons: reasons
      .slice(0, MAX_REASONS)
      .map((reason) => untrustedBlock('reason', reason, maxChars)),
  };
}
