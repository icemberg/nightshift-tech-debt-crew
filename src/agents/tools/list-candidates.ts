import { tool, type ToolDefinition } from '@future-agi/omega-core';
import { z } from 'zod';

import { issueFacts } from '../../domain/policies/issue-facts.ts';
import { untrustedBlock } from '../../domain/policies/untrusted-text.ts';
import type { CandidateBoard } from '../candidate-board.ts';
import type { ToolErrors } from './tool-errors.ts';

export function listCandidatesTool(
  board: CandidateBoard,
  errors: ToolErrors,
  maxChars: number,
): ToolDefinition {
  return tool({
    name: 'list_candidates',
    description:
      'Lists the issues that may be queued now, each with a key and an issue block, and how each rule went tonight.',
    schema: z.strictObject({}),
    execute: () =>
      errors.guard(() =>
        Promise.resolve({
          candidates: board.issues.map((issue) => ({
            key: issue.key,
            effortMinutes: issue.effortMinutes,
            issue: untrustedBlock('issue', issueFacts(issue), maxChars),
          })),
          tonight: board.records.map((record) => ({ ...record })),
        }),
      ),
  });
}
