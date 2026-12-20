import { describe, expect, it } from 'vitest';

import {
  apiKeyVariableOf,
  MODEL_API_KEYS,
  modelKeyStatuses,
  parseModelPrice,
} from '../../../src/config/models.ts';
import { loadConfig, SECRET_KEYS } from '../../../src/config/schema.ts';
import { configErrorFor, validConfigEnv, type Env } from '../../support/config-env.ts';

const VENDORS = Object.entries(MODEL_API_KEYS);

/** Every agent uses one model of the vendor, and no key is set. */
function envFor(vendor: string, overrides: Env = {}): Env {
  const model = `${vendor}:some-model`;
  return validConfigEnv({
    SCOUT_MODEL: model,
    FIXER_MODEL: model,
    VERIFIER_MODEL: model,
    REPORTER_MODEL: model,
    MODEL_PRICES: `${model}=1/2`,
    OPENAI_API_KEY: undefined,
    ...overrides,
  });
}

describe('the model vendors', () => {
  it('are the ten the crew supports, each with its own key', () => {
    expect(MODEL_API_KEYS).toEqual({
      openai: 'OPENAI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
      gemini: 'GEMINI_API_KEY',
      deepseek: 'DEEPSEEK_API_KEY',
      qwen: 'DASHSCOPE_API_KEY',
      zai: 'ZAI_API_KEY',
      sarvam: 'SARVAM_API_KEY',
      groq: 'GROQ_API_KEY',
      mistral: 'MISTRAL_API_KEY',
      aicredits: 'AICREDITS_API_KEY',
    });
  });

  it.each(VENDORS)('%s works with only its own key, %s', (vendor, key) => {
    const config = loadConfig(envFor(vendor, { [key]: 'a-key' }));

    expect(config.SCOUT_MODEL).toBe(`${vendor}:some-model`);
    expect(config).toMatchObject({ [key]: 'a-key' });
  });

  it.each(VENDORS)('%s is refused without %s', (vendor, key) => {
    const error = configErrorFor(envFor(vendor));

    expect(error.problems).toEqual(
      new Map([[key, ['is required, since an agent uses a model of this vendor']]]),
    );
  });

  it('need every key when the agents use different ones', () => {
    const env = envFor('openai', {
      VERIFIER_MODEL: 'groq:openai/gpt-oss-120b',
      MODEL_PRICES: 'openai:some-model=1/2, groq:openai/gpt-oss-120b=0.15/0.6',
    });

    expect(configErrorFor(env).context).toEqual({ variables: ['OPENAI_API_KEY', 'GROQ_API_KEY'] });
  });

  it.each(['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna'])(
    'take the aicredits model %s, whose name holds a slash, with its price',
    (name) => {
      const env = envFor('aicredits', {
        SCOUT_MODEL: `aicredits:${name}`,
        MODEL_PRICES: `aicredits:some-model=1/2, aicredits:${name}=1/5`,
        AICREDITS_API_KEY: 'a-key',
      });

      const config = loadConfig(env);

      expect(config.SCOUT_MODEL).toBe(`aicredits:${name}`);
      expect(config.MODEL_PRICES).toContainEqual({
        model: `aicredits:${name}`,
        inputPerMillionUsd: 1,
        outputPerMillionUsd: 5,
      });
    },
  );

  it.each([
    'glm:glm-4.6',
    'ollama:llama3',
    'gpt-4.1',
    'openai:',
    'constructor:x',
    'OpenAI:gpt-4.1',
  ])('refuse the model %j, without repeating it', (model) => {
    const error = configErrorFor(validConfigEnv({ SCOUT_MODEL: model }));

    expect(apiKeyVariableOf(model)).toBeUndefined();
    expect(error.context).toEqual({ variables: ['SCOUT_MODEL'] });
    expect(error.message).toContain(
      'must be vendor:model, with one of the vendors openai, anthropic, gemini, deepseek, qwen, zai, sarvam, groq, mistral, aicredits',
    );
  });

  it('have keys that are all secrets', () => {
    expect(SECRET_KEYS).toEqual(expect.arrayContaining(Object.values(MODEL_API_KEYS)));
  });
});

describe('MODEL_PRICES', () => {
  it('gives each model its prices, frozen', () => {
    const prices = ' openai:gpt-4.1 = 2 / 8 , anthropic:claude-sonnet-5=3/15.5 ';

    const { MODEL_PRICES } = loadConfig(validConfigEnv({ MODEL_PRICES: prices }));

    expect(MODEL_PRICES).toEqual([
      { model: 'openai:gpt-4.1', inputPerMillionUsd: 2, outputPerMillionUsd: 8 },
      { model: 'anthropic:claude-sonnet-5', inputPerMillionUsd: 3, outputPerMillionUsd: 15.5 },
    ]);
    expect(Object.isFrozen(MODEL_PRICES)).toBe(true);
    expect(MODEL_PRICES.every((price) => Object.isFrozen(price))).toBe(true);
  });

  it.each([
    '2/8',
    'openai:gpt-4.1',
    'openai:gpt-4.1=2',
    'openai:gpt-4.1=2/8/1',
    'openai:gpt-4.1=0/8',
    'openai:gpt-4.1=2/0',
    'openai:gpt-4.1=-2/8',
    'openai:gpt-4.1=2e3/8',
    'openai:gpt-4.1=$2/$8',
    'ollama:llama3=1/1',
  ])('refuses %j', (value) => {
    const error = configErrorFor(validConfigEnv({ MODEL_PRICES: `openai:gpt-4.1=2/8,${value}` }));

    expect(parseModelPrice(value)).toBeUndefined();
    expect(error.problems).toEqual(
      new Map([
        [
          'MODEL_PRICES',
          ['must list vendor:model=input/output, in US dollars per million tokens, both above 0'],
        ],
      ]),
    );
  });

  it('refuses two prices for one model', () => {
    const env = validConfigEnv({ MODEL_PRICES: 'openai:gpt-4.1=2/8,openai:gpt-4.1=1/1' });

    expect(configErrorFor(env).message).toContain('MODEL_PRICES: must list each model once');
  });

  it('must hold every model in use, and the error names the setting', () => {
    const env = validConfigEnv({ REPORTER_MODEL: 'openai:gpt-4.1-mini' });

    expect(configErrorFor(env).message).toBe(
      'Invalid configuration:\n  MODEL_PRICES: has no price for the model in REPORTER_MODEL',
    );
  });
});

describe('modelKeyStatuses', () => {
  it('lists each needed key once, with no value, also when other settings are invalid', () => {
    const env = {
      SCOUT_MODEL: 'openai:gpt-4.1',
      FIXER_MODEL: 'openai:gpt-4.1-mini',
      VERIFIER_MODEL: ' zai:glm-4.6 ',
      REPORTER_MODEL: 'unknown:model',
      OPENAI_API_KEY: 'a-key',
      ZAI_API_KEY: '  ',
      GROQ_API_KEY: 'not-needed',
    };

    expect(modelKeyStatuses(env)).toEqual([
      { variable: 'OPENAI_API_KEY', present: true },
      { variable: 'ZAI_API_KEY', present: false },
    ]);
    expect(modelKeyStatuses({})).toEqual([]);
  });
});
