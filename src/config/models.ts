import { isPlainDecimal } from './plain-number.ts';

/** The model vendors an agent may use, each with the variable that holds its API key. */
export const MODEL_API_KEYS = Object.freeze({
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
} as const);

export type ModelApiKey = (typeof MODEL_API_KEYS)[keyof typeof MODEL_API_KEYS];

const KEY_BY_VENDOR: ReadonlyMap<string, ModelApiKey> = new Map(Object.entries(MODEL_API_KEYS));

/** The API of aicredits.in, a gateway to the models of many vendors. Omega does not know it. */
export const AICREDITS_URL = 'https://api.aicredits.in/v1';

/** The variables that name the model of an agent. */
export const MODEL_SETTINGS = [
  'SCOUT_MODEL',
  'FIXER_MODEL',
  'VERIFIER_MODEL',
  'REPORTER_MODEL',
] as const;

/** What a model costs, in US dollars per million tokens. */
export interface ModelPrice {
  /** In the form vendor:model, as the agent settings name it. */
  readonly model: string;
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
}

const MODEL_ID = /^([a-z]+):\S+$/;

/** The key a vendor:model id needs, or undefined when it has another form or an unknown vendor. */
export function apiKeyVariableOf(model: string): ModelApiKey | undefined {
  return KEY_BY_VENDOR.get(MODEL_ID.exec(model)?.[1] ?? '');
}

export function isAicreditsModel(model: string): boolean {
  return apiKeyVariableOf(model) === MODEL_API_KEYS.aicredits;
}

/** Reads vendor:model=input/output, or gives undefined when the text is anything else. */
export function parseModelPrice(text: string): ModelPrice | undefined {
  const separator = text.lastIndexOf('=');
  const model = text.slice(0, Math.max(separator, 0)).trim();
  const [input, output, ...rest] = text.slice(separator + 1).split('/');
  const inputPerMillionUsd = positiveOf(input);
  const outputPerMillionUsd = positiveOf(output);
  if (
    apiKeyVariableOf(model) === undefined ||
    inputPerMillionUsd === undefined ||
    outputPerMillionUsd === undefined ||
    rest.length > 0
  ) {
    return undefined;
  }
  return Object.freeze({ model, inputPerMillionUsd, outputPerMillionUsd });
}

// A price of 0 would let a model run for ever without reaching MAX_RUN_USD.
function positiveOf(text: string | undefined): number | undefined {
  const value = text?.trim() ?? '';
  return isPlainDecimal(value) && Number(value) > 0 ? Number(value) : undefined;
}

export interface ModelKeyStatus {
  readonly variable: ModelApiKey;
  readonly present: boolean;
}

/**
 * Each API key the configured models need, once, and whether it is set. Never the key itself. It works
 * with settings that are otherwise invalid; a model with an unknown vendor needs no key.
 */
export function modelKeyStatuses(
  env: Readonly<Record<string, string | undefined>>,
): readonly ModelKeyStatus[] {
  const values = new Map(Object.entries(env));
  const valueOf = (name: string): string => values.get(name)?.trim() ?? '';
  const needed = MODEL_SETTINGS.flatMap((setting) => apiKeyVariableOf(valueOf(setting)) ?? []);
  return [...new Set(needed)].map((variable) => ({ variable, present: valueOf(variable) !== '' }));
}
