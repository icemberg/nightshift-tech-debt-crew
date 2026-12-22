import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { rateLimitWaiter } from '../../../src/application/rate-limits.ts';
import { PermanentError, RateLimitedError, TransientError } from '../../../src/domain/errors.ts';
import {
  FetchHttpClient,
  type FetchHttpClientOptions,
} from '../../../src/infrastructure/http/fetch-http-client.ts';
import { getJson } from '../../../src/infrastructure/http/http-client.ts';
import { RateLimitedHttpClient } from '../../../src/infrastructure/http/rate-limited-http-client.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW } from '../../support/domain.ts';
import {
  closeServer,
  listenOnLoopback,
  readBody,
  type ListeningServer,
} from '../../support/http-stub.ts';
import { aWorld } from '../../support/use-case-world.ts';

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

    it.each<[string, number, Record<string, string>, number]>([
      ['429 with seconds', 429, { 'retry-after': '7' }, 7_000],
      ['429 with a date', 429, { 'retry-after': 'Thu, 01 Jan 2026 22:02:00 GMT' }, 120_000],
      ['429 with a reset', 429, { 'x-ratelimit-reset': '45' }, 45_000],
      ['429 without a word', 429, {}, 60_000],
      ['403 with Retry-After', 403, { 'retry-after': '90' }, 90_000],
      ['503 with Retry-After', 503, { 'retry-after': '300' }, 300_000],
    ])('reads HTTP %s as a rate limit', async (_what, code, headers, waitMs) => {
      answers = [(response) => response.writeHead(code, headers).end()];

      const error = await rejectionOf(get({ now: () => NOW }));

      expect(error).toBeInstanceOf(RateLimitedError);
      expect(error).toMatchObject({
        code: 'RATE_LIMITED',
        service: 'test',
        waitMs,
        context: { request: 'test.get', status: code },
      });
    });

    it.each([500, 502, 503, 504])('reports HTTP %i as transient', async (code) => {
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

  describe('FetchHttpClient.post', () => {
    const post = (options: FetchHttpClientOptions = {}, url = listening.origin): Promise<void> =>
      new FetchHttpClient(options).post({ name: 'test.post', url, body: { text: 'caf\u00E9' } });

    it('sends the body as JSON', async () => {
      const bodies: string[] = [];
      answers = [
        (response, request) => {
          void readBody(request).then((body) => {
            bodies.push(`${request.method ?? ''} ${body}`);
            response.writeHead(200).end('{"id":"1"}');
          });
        },
      ];

      await post();

      expect(bodies).toEqual(['POST {"text":"caf\u00E9"}']);
      expect(received.at(0)?.['content-type']).toBe('application/json');
    });

    it.each<[number, Record<string, string>, string]>([
      [401, {}, 'HTTP_AUTH'],
      [404, {}, 'HTTP_404'],
      [307, { location: '/elsewhere' }, 'HTTP_REDIRECT'],
      [500, {}, 'HTTP_500'],
      [429, { 'retry-after': '7' }, 'RATE_LIMITED'],
    ])('reads HTTP %i as `get` does, and sends nothing again', async (code, headers, expected) => {
      answers = [(response) => response.writeHead(code, headers).end(), status(200)];

      expect(await rejectionOf(post())).toMatchObject({ code: expected });
      expect(received).toHaveLength(1);
    });

    it('times out when the server never answers', async () => {
      answers = [() => undefined];

      expect(await rejectionOf(post({ timeoutMs: 200 }))).toMatchObject({ code: 'HTTP_TIMEOUT' });
    });

    it('never names the address in an error', async () => {
      for (const url of ['nope the-token', 'http://the-token.invalid/hook']) {
        const error = (await rejectionOf(post({}, url))) as Error;
        expect(JSON.stringify([error.message, error, error.cause])).not.toContain('the-token');
      }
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

  describe('RateLimitedHttpClient', () => {
    function waiting() {
      const world = aWorld();
      const endsAt = new Date(NOW.getTime() + 3_600_000);
      const direct = new FetchHttpClient({ now: () => world.clock.now() });
      const client = new RateLimitedHttpClient(direct, rateLimitWaiter({ ...world, endsAt }));
      const request = { name: 'sonar.issues', url: listening.origin, headers: { 'x-a': 'b' } };
      return { world, ask: () => client.get(request) };
    }

    it('waits exactly as long as asked, then sends the same request again', async () => {
      const { world, ask } = waiting();
      answers = [
        (response) => response.writeHead(429, { 'retry-after': '7' }).end(),
        status(200, 'ok'),
      ];

      expect(await ask()).toBe('ok');

      expect(world.clock.now().getTime() - NOW.getTime()).toBe(7_000);
      expect(received.map((headers) => headers['x-a'])).toEqual(['b', 'b']);
      expect(await world.runLog.readAll()).toMatchObject([
        { event: 'rate_limit.waiting', data: { service: 'sonar', waitMs: 7_000 } },
      ]);
    });

    it.each([400, 401, 403, 404, 500, 503])('sends nothing again after HTTP %i', async (code) => {
      const { world, ask } = waiting();
      answers = [status(code), status(200, 'ok')];

      await rejectionOf(ask());

      expect(received).toHaveLength(1);
      expect(world.clock.now()).toEqual(NOW);
    });
  });
});
