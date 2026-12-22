import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { PermanentError } from '../domain/errors.ts';
import { FIXABLE_ISSUE_TYPES, FIXABLE_SEVERITIES } from '../domain/policies/issue-specification.ts';
import { MIN_UNTRUSTED_TEXT_CHARS } from '../domain/policies/untrusted-text.ts';
import {
  absolutePath,
  list,
  modelId,
  modelPrices,
  positiveNumber,
  positiveWholeNumber,
  text,
  wholeNumberAtLeast,
} from './fields.ts';
import { apiKeyVariableOf, MODEL_API_KEYS, MODEL_SETTINGS } from './models.ts';

// Environment settings from ARCHITECTURE.md §11. Every message below is written here and names
// what is expected; none of them repeats the value that was given, so secrets never leak.

const PROJECT_DIR = fileURLToPath(new URL('../../', import.meta.url));

const REPO_SLUG = /^[\w.-]+\/[\w.-]+$/;
// Passed to Tirion as a command line value, so it must not look like a flag.
const TIRION_NAME = /^\w[\w.:/@-]*$/;
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const SEVERITY = z.enum(FIXABLE_SEVERITIES, {
  error: `must be one of ${FIXABLE_SEVERITIES.join(', ')}`,
});
const ISSUE_TYPES_MESSAGE = `must list one or more of ${FIXABLE_ISSUE_TYPES.join(', ')}`;
const ISSUE_TYPE = z.enum(FIXABLE_ISSUE_TYPES, { error: ISSUE_TYPES_MESSAGE });
const TEST_SANDBOX = z.enum(['docker', 'local'], { error: 'must be docker or local' });
const TRUE_OR_FALSE = z.enum(['true', 'false'], { error: 'must be true or false' });

function tirionName() {
  return text().regex(TIRION_NAME, 'must be a plain name, such as claude_code');
}

function isHttpsUrl(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === 'https:';
}

const SettingsSchema = z.object({
  TARGET_REPO_PATH: absolutePath(),
  TARGET_REPO_SLUG: text().regex(REPO_SLUG, 'must be owner/repo'),
  TARGET_DEFAULT_BRANCH: text().default('main'),
  MAVEN_REPO_LOCAL: absolutePath().optional(),
  RUNS_DIR: absolutePath().default(join(PROJECT_DIR, 'runs')),
  STATE_DIR: absolutePath().default(join(PROJECT_DIR, '.nightshift')),
  TEST_SANDBOX: TEST_SANDBOX.default('docker'),
  SONAR_TOKEN: text(),
  SONAR_ORGANIZATION: text(),
  SONAR_PROJECT_KEY: text(),
  ALLOWED_RULES: list().pipe(z.array(z.string()).min(1, 'must list at least one rule')),
  ALLOWED_TYPES: list()
    .pipe(z.array(ISSUE_TYPE).min(1, ISSUE_TYPES_MESSAGE))
    .default([...FIXABLE_ISSUE_TYPES]),
  MAX_SEVERITY: SEVERITY.default('MINOR'),
  MAX_EFFORT_MINUTES: positiveWholeNumber().default(30),
  MAX_FILES_PER_FIX: positiveWholeNumber().default(3),
  MAX_LINES_PER_FIX: positiveWholeNumber().default(50),
  EXCLUDED_PATHS: list().default([]),
  MAX_TASKS_PER_NIGHT: positiveWholeNumber().default(10),
  MAX_TASKS_PER_SCOUT: positiveWholeNumber().default(3),
  MAX_ATTEMPTS_PER_TASK: positiveWholeNumber().default(2),
  TIRION_TIMEOUT_SECONDS: positiveWholeNumber().default(900),
  TIRION_MAX_MODEL_REQUESTS: positiveWholeNumber().default(50),
  TIRION_MAX_USD_PER_REQUEST: positiveNumber().default(0.005),
  MAX_RUN_USD: positiveNumber().default(2),
  GATE_TIMEOUT_MINUTES: positiveWholeNumber().default(10),
  MAX_CONSECUTIVE_FAILURES: positiveWholeNumber().default(3),
  MAX_UNTRUSTED_TEXT_CHARS: wholeNumberAtLeast(MIN_UNTRUSTED_TEXT_CHARS).default(4000),
  SHIFT_END_TIME: text().regex(CLOCK_TIME, 'must be HH:MM (24-hour)').default('06:00'),
  SCOUT_INTERVAL_MINUTES: positiveWholeNumber().default(30),
  AUTO_MERGE: TRUE_OR_FALSE.transform((value) => value === 'true').default(false),
  DISCORD_WEBHOOK_URL: text().refine(isHttpsUrl, 'must be an https URL').optional(),
  SCOUT_MODEL: modelId(),
  FIXER_MODEL: modelId(),
  VERIFIER_MODEL: modelId(),
  REPORTER_MODEL: modelId(),
  OPENAI_API_KEY: text().optional(),
  ANTHROPIC_API_KEY: text().optional(),
  GEMINI_API_KEY: text().optional(),
  DEEPSEEK_API_KEY: text().optional(),
  DASHSCOPE_API_KEY: text().optional(),
  ZAI_API_KEY: text().optional(),
  SARVAM_API_KEY: text().optional(),
  GROQ_API_KEY: text().optional(),
  MISTRAL_API_KEY: text().optional(),
  AICREDITS_API_KEY: text().optional(),
  MODEL_PRICES: modelPrices(),
  FIXER_TIRION_PROFILE: tirionName().optional(),
  FIXER_TIRION_MODEL: tirionName().optional(),
});

const ConfigSchema = SettingsSchema.superRefine((config, context) => {
  // Another provider does not know the model saved in Tirion, so a profile alone fails every fix.
  if (config.FIXER_TIRION_PROFILE !== undefined && config.FIXER_TIRION_MODEL === undefined) {
    const message = 'is required when FIXER_TIRION_PROFILE is set';
    context.addIssue({ code: 'custom', path: ['FIXER_TIRION_MODEL'], message });
  }
  if (config.TEST_SANDBOX === 'docker' && config.MAVEN_REPO_LOCAL === undefined) {
    const message = 'is required, unless TEST_SANDBOX is local';
    context.addIssue({ code: 'custom', path: ['MAVEN_REPO_LOCAL'], message });
  }
  // Git cleans the target between fixes and commits what changed there, so these must live elsewhere.
  const { MAVEN_REPO_LOCAL, RUNS_DIR, STATE_DIR } = config;
  for (const [key, folder] of Object.entries({ MAVEN_REPO_LOCAL, RUNS_DIR, STATE_DIR })) {
    if (isInside(config.TARGET_REPO_PATH, folder)) {
      const message = 'must be outside TARGET_REPO_PATH';
      context.addIssue({ code: 'custom', path: [key], message });
    }
  }
  requireModelKeysAndPrices(config, context);
});

function requireModelKeysAndPrices(
  config: z.output<typeof SettingsSchema>,
  context: z.RefinementCtx,
): void {
  const values = new Map<string, unknown>(Object.entries(config));
  for (const setting of MODEL_SETTINGS) {
    const model = String(values.get(setting));
    const key = apiKeyVariableOf(model);
    // Without a key variable the model itself is refused, which says enough.
    if (key !== undefined && values.get(key) === undefined) {
      const message = 'is required, since an agent uses a model of this vendor';
      context.addIssue({ code: 'custom', path: [key], message });
    }
    if (key !== undefined && !config.MODEL_PRICES.some((price) => price.model === model)) {
      const message = `has no price for the model in ${setting}`;
      context.addIssue({ code: 'custom', path: ['MODEL_PRICES'], message });
    }
  }
}

/** True when the path is the folder itself or anything under it. */
function isInside(folder: string, path: string | undefined): boolean {
  if (path === undefined) {
    return false;
  }
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

type ParsedConfig = z.output<typeof ConfigSchema>;

export type ConfigKey = keyof ParsedConfig;

/**
 * The validated settings. Frozen, lists included. Mapping over `keyof ParsedConfig` keeps optional
 * keys such as DISCORD_WEBHOOK_URL optional under exactOptionalPropertyTypes.
 */
export type Config = {
  readonly [K in keyof ParsedConfig]: ParsedConfig[K] extends (infer Item)[]
    ? readonly Item[]
    : ParsedConfig[K];
};

/** Where the tests of the target run. */
export type TestSandbox = Config['TEST_SANDBOX'];

/** Every environment variable the crew reads, in .env.example order. */
export const CONFIG_KEYS: readonly ConfigKey[] = Object.freeze(
  Object.keys(SettingsSchema.shape) as ConfigKey[],
);

/** Variables whose values must never appear in a log, prompt, report or error. */
export const SECRET_KEYS: readonly ConfigKey[] = Object.freeze([
  'SONAR_TOKEN',
  'DISCORD_WEBHOOK_URL',
  ...Object.values(MODEL_API_KEYS),
]);

/** Invalid or missing settings. The message names each variable and what it expects, no values. */
export class InvalidConfigError extends PermanentError {
  /** What each variable expects, by its name. Holds no values either. */
  public readonly problems: ReadonlyMap<string, readonly string[]>;

  public constructor(problems: ReadonlyMap<string, readonly string[]>) {
    const lines = [...problems].map(([key, reasons]) => `  ${key}: ${reasons.join('; ')}`);
    super('CONFIG_INVALID', `Invalid configuration:\n${lines.join('\n')}`, {
      context: { variables: [...problems.keys()] },
    });
    this.problems = problems;
  }
}

/**
 * Validates the environment once at start-up and fails fast with every problem in one error.
 * Empty or blank values count as unset; unknown variables are ignored.
 *
 * @throws InvalidConfigError when any setting is missing or invalid.
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const result = ConfigSchema.safeParse(pickKnownVariables(env));
  if (!result.success) {
    throw new InvalidConfigError(groupProblems(result.error.issues));
  }
  return freezeConfig(result.data);
}

function pickKnownVariables(env: Readonly<Record<string, string | undefined>>): object {
  const known: ReadonlySet<string> = new Set(CONFIG_KEYS);
  const picked = new Map<string, string>();
  for (const [key, value] of Object.entries(env)) {
    const trimmed = value?.trim() ?? '';
    if (known.has(key) && trimmed !== '') {
      picked.set(key, trimmed);
    }
  }
  return Object.fromEntries(picked);
}

function groupProblems(issues: z.ZodError['issues']): ReadonlyMap<string, readonly string[]> {
  const problems = new Map<string, string[]>();
  for (const issue of issues) {
    const key = String(issue.path[0] ?? 'config');
    const known = problems.get(key) ?? [];
    // Each wrong item of a list gives the same message.
    problems.set(key, known.includes(issue.message) ? known : [...known, issue.message]);
  }
  return problems;
}

function freezeConfig(parsed: ParsedConfig): Config {
  return Object.freeze({
    ...parsed,
    ALLOWED_RULES: Object.freeze([...parsed.ALLOWED_RULES]),
    ALLOWED_TYPES: Object.freeze([...parsed.ALLOWED_TYPES]),
    EXCLUDED_PATHS: Object.freeze([...parsed.EXCLUDED_PATHS]),
    MODEL_PRICES: Object.freeze([...parsed.MODEL_PRICES]),
  });
}
