import { join } from 'node:path';

import type { CrewAgent } from '../agents/crew-agents.ts';
import { AGENT_NAMES, loadPrompt, type AgentName } from '../agents/prompts.ts';
import type { FixIssueOptions } from '../application/use-cases/fix-issue.ts';
import type { ScoutIssuesOptions } from '../application/use-cases/scout-issues.ts';
import type { VerifyFixOptions } from '../application/use-cases/verify-fix.ts';
import { SECRET_KEYS, type Config } from '../config/schema.ts';
import { FixLimits } from '../domain/policies/fix-limits.ts';
import { safeIssuePolicy } from '../domain/policies/issue-specification.ts';
import { NoGamingPolicy } from '../domain/policies/no-gaming-policy.ts';
import { SecretRedactor } from '../infrastructure/logging/secret-redactor.ts';
import type { FileHandedOverIssuesOptions } from '../infrastructure/persistence/file-handed-over-issues.ts';
import type { SonarConnection } from '../infrastructure/sonar/sonar-connection.ts';
import type { TirionCliCodeFixerOptions } from '../infrastructure/tirion/tirion-cli-code-fixer.ts';

// Turns the settings into the options of the use cases and the agents. container.ts builds them.

export function scoutOptions(config: Config): ScoutIssuesOptions {
  return {
    policy: safeIssuePolicy({
      allowedRules: config.ALLOWED_RULES,
      allowedTypes: config.ALLOWED_TYPES,
      maxSeverity: config.MAX_SEVERITY,
      maxEffortMinutes: config.MAX_EFFORT_MINUTES,
      excludedPaths: config.EXCLUDED_PATHS,
    }),
    maxTasksPerNight: config.MAX_TASKS_PER_NIGHT,
    maxTasksPerScout: config.MAX_TASKS_PER_SCOUT,
    maxAttemptsPerTask: config.MAX_ATTEMPTS_PER_TASK,
    maxRunUsd: config.MAX_RUN_USD,
  };
}

export function fixOptions(config: Config): FixIssueOptions {
  return {
    fixLimits: new FixLimits({
      maxFiles: config.MAX_FILES_PER_FIX,
      maxLines: config.MAX_LINES_PER_FIX,
      excludedPaths: config.EXCLUDED_PATHS,
    }),
    noGaming: new NoGamingPolicy(),
    maxRunUsd: config.MAX_RUN_USD,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
  };
}

export function verifyOptions(config: Config, sonarUrl: string, dryRun: boolean): VerifyFixOptions {
  return {
    defaultBranch: config.TARGET_DEFAULT_BRANCH,
    project: { baseUrl: sonarUrl, projectKey: config.SONAR_PROJECT_KEY },
    gateTimeoutMinutes: config.GATE_TIMEOUT_MINUTES,
    autoMerge: config.AUTO_MERGE,
    dryRun,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
  };
}

export function tirionOptions(config: Config): Omit<TirionCliCodeFixerOptions, 'instructions'> {
  return {
    repoPath: config.TARGET_REPO_PATH,
    timeoutSeconds: config.TIRION_TIMEOUT_SECONDS,
    maxModelRequests: config.TIRION_MAX_MODEL_REQUESTS,
    maxUsdPerRequest: config.TIRION_MAX_USD_PER_REQUEST,
    maxRunUsd: config.MAX_RUN_USD,
    maxUntrustedTextChars: config.MAX_UNTRUSTED_TEXT_CHARS,
    providerProfile: config.FIXER_TIRION_PROFILE,
    model: config.FIXER_TIRION_MODEL,
  };
}

/** One record for all nights. A dry run keeps its own, so that nothing it hands over binds a real night. */
export function handedOverOptions(
  { STATE_DIR: ledgersFolder }: Config,
  night: string,
  dryRun: boolean,
): FileHandedOverIssuesOptions {
  const folder = dryRun ? join(ledgersFolder, night) : ledgersFolder;
  return { path: join(folder, 'handed-over.json'), ledgersFolder };
}

export function sonarConnection(config: Config, baseUrl: string): SonarConnection {
  return {
    baseUrl,
    token: config.SONAR_TOKEN,
    organization: config.SONAR_ORGANIZATION,
    projectKey: config.SONAR_PROJECT_KEY,
  };
}

/** The values nothing may show, from the settings or straight from the environment. */
export function secretsIn(settings: object): readonly string[] {
  const names: ReadonlySet<string> = new Set(SECRET_KEYS);
  return Object.entries(settings).flatMap(([name, value]: [string, unknown]) =>
    names.has(name) && typeof value === 'string' ? [value.trim()] : [],
  );
}

/** Removes the crew's secrets from text. Also takes the environment, to work with invalid settings. */
export function createRedactor(settings: object): SecretRedactor {
  return new SecretRedactor(secretsIn(settings));
}

/** Who worked, for the morning report. */
export function crewLines(config: Config): readonly string[] {
  return [...crewAgents(config)].map(
    ([name, { model, prompt }]) => `${name}: ${model}, prompt version ${prompt.version}`,
  );
}

/** The model and the prompt of each agent. */
export function crewAgents(config: Config): ReadonlyMap<AgentName, CrewAgent> {
  const models = new Map<AgentName, string>([
    ['scout', config.SCOUT_MODEL],
    ['fixer', config.FIXER_MODEL],
    ['verifier', config.VERIFIER_MODEL],
    ['reporter', config.REPORTER_MODEL],
  ]);
  return new Map(
    AGENT_NAMES.map((name) => [name, { prompt: loadPrompt(name), model: models.get(name) ?? '' }]),
  );
}
