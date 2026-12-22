import { z } from 'zod';

import { NightShiftError } from '../../domain/errors.ts';
import { ATTEMPT_OUTCOMES } from '../../domain/model/attempt.ts';
import { FixTask, type FixTaskState } from '../../domain/model/fix-task.ts';
import { HAND_OVER_CAUSES } from '../../domain/model/hand-over-cause.ts';
import { ISSUE_TYPES, SEVERITIES } from '../../domain/model/sonar-issue.ts';
import { TASK_STATUSES } from '../../domain/model/task-status.ts';
import { parseJson, type JsonParse } from '../json/parse-json.ts';

/** Raised when the file's shape changes, so an old program never misreads a new file. */
const LEDGER_VERSION = 1;

const issueSchema = z.strictObject({
  key: z.string().min(1),
  rule: z.string().min(1),
  type: z.enum(ISSUE_TYPES),
  severity: z.enum(SEVERITIES),
  component: z.string().min(1),
  line: z.int().positive().optional(),
  message: z.string(),
  effortMinutes: z.number().nonnegative(),
  hasSecurityImpact: z.boolean(),
  cleanCodeAttribute: z.string().min(1).optional(),
  updatedAt: z.iso.datetime().optional(),
});

const descriptionSchema = z.strictObject({
  change: z.string(),
  risk: z.string(),
  summary: z.string(),
  behaviourChange: z.string().optional(),
});

const attemptSchema = z.strictObject({
  number: z.int().positive(),
  startedAt: z.iso.datetime(),
  outcome: z.enum(ATTEMPT_OUTCOMES),
  feedback: z.string().optional(),
  changedFiles: z.array(z.string()),
  commitSha: z.string().min(1).optional(),
  description: descriptionSchema.optional(),
});

const taskSchema = z.strictObject({
  issue: issueSchema,
  status: z.enum(TASK_STATUSES),
  attempts: z.array(attemptSchema),
  branch: z.string().min(1),
  brief: z.string().optional(),
  pullRequestUrl: z.string().min(1).optional(),
  pullRequestNumber: z.int().positive().optional(),
  lastFeedback: z.string().optional(),
  handOverCause: z.enum(HAND_OVER_CAUSES).optional(),
  updatedAt: z.iso.datetime(),
  maxAttempts: z.int().positive(),
});

const ledgerSchema = z.strictObject({
  version: z.literal(LEDGER_VERSION),
  tasks: z.array(taskSchema),
});

/** The ledger as JSON a person can read: it is part of the night's proof. */
export function formatLedger(tasks: readonly FixTaskState[]): string {
  return `${JSON.stringify({ version: LEDGER_VERSION, tasks }, null, 2)}\n`;
}

/** The tasks of a ledger file, or what is wrong with it. */
export function parseLedger(text: string): JsonParse<readonly FixTask[]> {
  const parsed = parseJson(text, ledgerSchema);
  if (!parsed.ok) {
    return parsed;
  }
  const keys = parsed.value.tasks.map((task) => task.issue.key);
  if (new Set(keys).size !== keys.length) {
    return { ok: false, problem: 'it lists the same issue key twice' };
  }
  try {
    return { ok: true, value: parsed.value.tasks.map((task) => FixTask.restore(task)) };
  } catch (error) {
    if (error instanceof NightShiftError) {
      return { ok: false, problem: error.message };
    }
    throw error;
  }
}
