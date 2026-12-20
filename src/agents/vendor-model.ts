import { createProviderFromModel, type ModelProvider } from '@future-agi/omega-core';

/** Builds the provider of a vendor:model id. Its id must be the model id, which is how agents name it. */
export type ModelFactory = (model: string, apiKey: string) => ModelProvider;

/** Longest silence, and longest whole answer, of one model call. */
const IDLE_TIMEOUT_MS = 2 * 60_000;
const TOTAL_TIMEOUT_MS = 10 * 60_000;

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
