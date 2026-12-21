import { resolve } from 'node:path';

import { InvalidConfigError, loadConfig } from '../../src/config/schema.ts';

export type Env = Record<string, string | undefined>;

/** A complete, valid environment; tests override only the variables they are about. */
export function validConfigEnv(overrides: Env = {}): Env {
  return {
    TARGET_REPO_PATH: resolve('target-repo'),
    TARGET_REPO_SLUG: 'icemberg/sample-java',
    SONAR_TOKEN: 'test-sonar-token',
    SONAR_ORGANIZATION: 'icemberg',
    SONAR_PROJECT_KEY: 'icemberg_sample-java',
    ALLOWED_RULES: 'java:S1118',
    SCOUT_MODEL: 'openai:gpt-4.1',
    FIXER_MODEL: 'openai:gpt-4.1',
    VERIFIER_MODEL: 'openai:gpt-4.1',
    REPORTER_MODEL: 'openai:gpt-4.1',
    OPENAI_API_KEY: 'test-model-key',
    MODEL_PRICES: 'openai:gpt-4.1=2/8',
    // Most tests are not about the sandbox; those that are set docker.
    TEST_SANDBOX: 'local',
    ...overrides,
  };
}

/** The settings for a crew whose agents all use a model of aicredits. */
export const AICREDITS_ENV: Readonly<Env> = {
  SCOUT_MODEL: 'aicredits:openai/gpt-6-luna',
  FIXER_MODEL: 'aicredits:anthropic/claude-haiku-5.5',
  VERIFIER_MODEL: 'aicredits:anthropic/claude-haiku-5.5',
  REPORTER_MODEL: 'aicredits:openai/gpt-6-luna',
  AICREDITS_API_KEY: 'the-aicredits-key',
  MODEL_PRICES: 'aicredits:openai/gpt-6-luna=1/4,aicredits:anthropic/claude-haiku-5.5=1/5',
};

/** Runs loadConfig and returns the InvalidConfigError it must throw. */
export function configErrorFor(env: Env): InvalidConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof InvalidConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected loadConfig to throw InvalidConfigError');
}
