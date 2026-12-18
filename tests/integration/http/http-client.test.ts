import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { BASE_DELAY_MS, MAX_TRIES } from '../../../src/domain/policies/backoff.ts';
import {
  FetchHttpClient,
  type FetchHttpClientOptions,
} from '../../../src/infrastructure/http/fetch-http-client.ts';
import { getJson } from '../../../src/infrastructure/http/http-client.ts';
import { RetryingHttpClient } from '../../../src/infrastructure/http/retrying-http-client.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { closeServer, listenOnLoopback, type ListeningServer } from '../../support/http-stub.ts';

type Answer = (response: ServerResponse, request: IncomingMessage) => void;

function status(code: number, body = ''): Answer {
  return (response) => {
    response.writeHead(code).end(body);
  };
}

describe('HTTP clients', { timeout: 20_000 }, () => {
  let listening: ListeningServer;
  let answers: Answer[];
  let received: IncomingHttpHeaders[];

  beforeEach(async () => {
    answers = [];
    received = [];
    listening = await listenOnLoopback();
    listening.server.on('request', (request, response) => {
      received.push(request.headers);
      // Each request takes the next answer; the last one repeats.
      const answer = answers.length > 1 ? answers.shift() : answers.at(0);
      (answer ?? status(404))(response, request);
    });
  });

  afterEach(async () => {
    await closeServer(listening.server);
  });

  function get(options: FetchHttpClientOptions = {}, path = '/data'): Promise<string> {
    return new FetchHttpClient(options).get({
      name: 'test.get',
      url: `${listening.origin}${path}`,
    });
  }

  describe('FetchHttpClient', () => {
    it('returns the body and sends the headers', async () => {
      answers = [status(200, 'caf\u00E9')];

      const body = await new FetchHttpClient().get({
        name: 'test.get',
        url: listening.origin,
        headers: { authorization: 'Bearer test' },
      });

      expect(body).toBe('caf\u00E9');
      expect(received.at(0)?.authorization).toBe('Bearer test');
    });

    it('returns an empty body for 204', async () => {
      answers = [status(204)];

      expect(await get()).toBe('');
    });

    it.each([429, 500, 502, 503, 504])('reports HTTP %i as transient', async (code) => {
      answers = [status(code)];

      const error = await rejectionOf(get());

      expect(error).toBeInstanceOf(TransientError);
      expect(error).toMatchObject({ code: `HTTP_${String(code)}` });
    });

    it.each([
      [401, 'HTTP_AUTH'],
      [403, 'HTTP_AUTH'],
      [400, 'HTTP_400'],
      [404, 'HTTP_404'],
    ])('reports HTTP %i as permanent', async (code, expected) => {
      answers = [status(code)];

      const error = await rejectionOf(get());

      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({
        code: expected,
        context: { request: 'test.get', status: code },
      });
    });

    it.each([301, 302, 307, 308])('refuses to follow a %i redirect', async (code) => {
      answers = [
        (response) => response.writeHead(code, { location: '/elsewhere' }).end(),
        status(200, 'elsewhere'),
      ];

      expect(await rejectionOf(get())).toMatchObject({ code: 'HTTP_REDIRECT' });
      expect(received).toHaveLength(1);
    });

    it('times out when the server never answers', async () => {
      answers = [() => undefined];

      const error = await rejectionOf(get({ timeoutMs: 200 }));

      expect(error).toBeInstanceOf(TransientError);
      expect(error).toMatchObject({ code: 'HTTP_TIMEOUT' });
    });

    it('times out when the body stalls half way', async () => {
      answers = [
        (response) => {
          response.writeHead(200);
          response.write('half');
        },
      ];

      expect(await rejectionOf(get({ timeoutMs: 500 }))).toMatchObject({ code: 'HTTP_TIMEOUT' });
    });

    it('reports a dropped connection as transient', async () => {
      answers = [(_response, request) => request.socket.destroy()];

      const error = await rejectionOf(get());

      expect(error).toBeInstanceOf(TransientError);
      expect(error).toMatchObject({ code: 'HTTP_NETWORK' });
    });

    it('accepts a body at the size limit and refuses a bigger one', async () => {
      answers = [status(200, '12345')];

      expect(await get({ maxBodyBytes: 5 })).toBe('12345');
      const error = await rejectionOf(get({ maxBodyBytes: 4 }));

      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code: 'HTTP_BODY_TOO_LARGE' });
    });

    it('refuses a URL that is not valid', async () => {
      const error = await rejectionOf(new FetchHttpClient().get({ name: 'test.get', url: 'nope' }));

      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code: 'HTTP_INVALID_REQUEST' });
    });
  });

  describe('getJson', () => {
    const schema = z.object({ total: z.number() });
    const request = (): { name: string; url: string } => ({
      name: 'test.get',
      url: listening.origin,
    });

    it('returns a validated response', async () => {
      answers = [status(200, '{"total":3,"more":true}')];

      expect(await getJson(new FetchHttpClient(), request(), schema)).toEqual({ total: 3 });
    });

    it.each(['<html>', '{"total":"3"}'])('refuses the body %s', async (body) => {
      answers = [status(200, body)];

      const error = await rejectionOf(getJson(new FetchHttpClient(), request(), schema));

      expect(error).toBeInstanceOf(PermanentError);
      expect(error).toMatchObject({ code: 'INVALID_RESPONSE' });
    });
  });

  describe('RetryingHttpClient', () => {
    function retrying(clock: FixedClock): Promise<string> {
      const client = new RetryingHttpClient(new FetchHttpClient(), { clock, random: () => 0.5 });
      return client.get({ name: 'test.get', url: listening.origin });
    }

    it('retries 429 and 5xx with growing waits, then returns the body', async () => {
      const clock = new FixedClock();
      answers = [status(429), status(503), status(200, 'ok')];

      expect(await retrying(clock)).toBe('ok');
      expect(received).toHaveLength(3);
      expect(clock.now().getTime() - NOW.getTime()).toBe(BASE_DELAY_MS / 2 + BASE_DELAY_MS);
    });

    it(`gives up after ${String(MAX_TRIES)} tries`, async () => {
      answers = [status(503)];

      expect(await rejectionOf(retrying(new FixedClock()))).toMatchObject({ code: 'HTTP_503' });
      expect(received).toHaveLength(MAX_TRIES);
    });

    it.each([400, 401, 403, 404])('never retries HTTP %i', async (code) => {
      const clock = new FixedClock();
      answers = [status(code), status(200, 'ok')];

      expect(await rejectionOf(retrying(clock))).toBeInstanceOf(PermanentError);
      expect(received).toHaveLength(1);
      expect(clock.now()).toEqual(NOW);
    });
  });
});
