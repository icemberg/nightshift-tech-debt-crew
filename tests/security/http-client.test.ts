import type { ServerResponse } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { FetchHttpClient } from '../../src/infrastructure/http/fetch-http-client.ts';
import { getJson } from '../../src/infrastructure/http/http-client.ts';
import { rejectionOf } from '../contract/suites/contract.ts';
import { CANARY_PATTERN, canaryMarker } from '../support/canary-secrets.ts';
import { everythingShownBy } from '../support/error-text.ts';
import { closeServer, listenOnLoopback, type ListeningServer } from '../support/http-stub.ts';

// A webhook URL and an authorization header are both secrets, and a response body may echo them.
describe('HTTP errors never show a secret', { timeout: 20_000 }, () => {
  let listening: ListeningServer;
  let answer: (response: ServerResponse) => void;

  beforeEach(async () => {
    listening = await listenOnLoopback();
    listening.server.on('request', (_request, response) => {
      answer(response);
    });
  });

  afterEach(async () => {
    await closeServer(listening.server);
  });

  async function shownFor(url: string, header = canaryMarker('token')): Promise<string> {
    const client = new FetchHttpClient({ timeoutMs: 1_000, maxBodyBytes: 200 });
    const request = { name: 'test.get', url, headers: { authorization: `Bearer ${header}` } };
    return everythingShownBy(await rejectionOf(getJson(client, request, z.object({}))));
  }

  const ANSWERS: readonly (readonly [string, (response: ServerResponse) => void])[] = [
    ...[302, 401, 404, 429, 503].map(
      (status) =>
        [
          `HTTP ${String(status)}`,
          (response: ServerResponse): void => {
            response.writeHead(status, { location: canaryMarker('location') });
            response.end(canaryMarker('body'));
          },
        ] as const,
    ),
    ['a timeout', () => undefined],
    ['a dropped connection', (response) => response.socket?.destroy()],
    ['a body that is not JSON', (response) => response.end(canaryMarker('body'))],
    ['a body of the wrong shape', (response) => response.end(`["${canaryMarker('body')}"]`)],
    ['a body that is too large', (response) => response.end(canaryMarker('body').repeat(20))],
  ];

  it.each(ANSWERS)('for %s', async (_label, scripted) => {
    answer = scripted;

    expect(await shownFor(`${listening.origin}/hook/${canaryMarker('webhook')}`)).not.toMatch(
      CANARY_PATTERN,
    );
  });

  it('for a host that cannot be reached, a bad URL and a bad header', async () => {
    answer = (response) => response.socket?.destroy();
    const { port } = new URL(listening.origin);
    const shown = [
      // A .localhost name is never looked up outside this machine; some systems do not know it.
      await shownFor(`http://${canaryMarker('host')}.localhost:${port}/hook`),
      await shownFor(`not a url ${canaryMarker('webhook')}`),
      await shownFor(listening.origin, `line\nbreak ${canaryMarker('token')}`),
    ];

    expect(shown.join('\n')).not.toMatch(CANARY_PATTERN);
  });
});
