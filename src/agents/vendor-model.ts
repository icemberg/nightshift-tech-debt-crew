import {
  chatCompletionsModel,
  createProviderFromModel,
  type ModelProvider,
  type ModelStreamStallOptions,
} from '@future-agi/omega-core';

import { AICREDITS_URL, isAicreditsModel } from '../config/models.ts';

/** Builds the provider of a vendor:model id. Its id must be the model id, which is how agents name it. */
export type ModelFactory = (model: string, apiKey: string) => ModelProvider;

/** Longest silence, and longest whole answer, of one model call. */
const IDLE_TIMEOUT_MS = 2 * 60_000;
const TOTAL_TIMEOUT_MS = 10 * 60_000;
/** The same for aicredits, which itself waits this long for the vendor behind it. */
const AICREDITS_TIMEOUT_MS = 120_000;
// Omega would give up after 60 seconds without a first byte, also on a call that does not stream. It takes
// this option, but the type of chatCompletionsModel does not name it.
const AICREDITS_FIRST_BYTE: ModelStreamStallOptions = { firstByteTimeoutMs: AICREDITS_TIMEOUT_MS };

/**
 * The vendor's own API with exactly this key. Omega gets an empty environment, so it can neither pick up
 * another key nor route the call through a gateway. Its defaults that cost more or reach the web (priority
 * service, server-side search) are off. A refused call (HTTP 429, 502 to 504) is sent again at most 3 times.
 */
export function createVendorModel(
  model: string,
  apiKey: string,
  fetchModel?: typeof fetch,
): ModelProvider {
  if (isAicreditsModel(model)) {
    return createAicreditsModel(model, apiKey, fetchModel);
  }
  return createProviderFromModel(model, {
    apiKey,
    env: {},
    oneKey: false,
    providerDefaults: false,
    timeoutMs: IDLE_TIMEOUT_MS,
    totalTimeoutMs: TOTAL_TIMEOUT_MS,
    ...(fetchModel === undefined ? {} : { fetch: fetchModel }),
  });
}

/** aicredits speaks the OpenAI chat completions format. Its own model names hold a slash. */
function createAicreditsModel(
  model: string,
  apiKey: string,
  fetchModel?: typeof fetch,
): ModelProvider {
  return chatCompletionsModel({
    id: model,
    model: model.slice(model.indexOf(':') + 1),
    baseUrl: AICREDITS_URL,
    apiKey,
    ...AICREDITS_FIRST_BYTE,
    timeoutMs: AICREDITS_TIMEOUT_MS,
    totalTimeoutMs: AICREDITS_TIMEOUT_MS,
    retry: { maxRetries: 3 },
    ...(fetchModel === undefined ? {} : { fetch: fetchModel }),
  });
}
