import { afterEach, describe, expect, it } from 'vitest';

import { ScriptedModelServer, type ScriptedTurn } from '../../support/scripted-model-server.ts';

const REQUEST = {
  model: 'gpt-4.1',
  messages: [{ role: 'user', content: 'Pick the issues to fix.' }],
  tools: [{ type: 'function', function: { name: 'queue_task', parameters: { type: 'object' } } }],
};

describe('ScriptedModelServer', () => {
  let server: ScriptedModelServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  async function start(turns: readonly ScriptedTurn[]): Promise<ScriptedModelServer> {
    server = await ScriptedModelServer.start(turns);
    return server;
  }

  async function post(model: ScriptedModelServer, body: unknown): Promise<Response> {
    return fetch(`${model.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  }

  async function chunksOf(response: Response): Promise<unknown[]> {
    const text = await response.text();
    expect(text.endsWith('data: [DONE]\n\n')).toBe(true);
    return text
      .split('\n\n')
      .filter((event) => event.startsWith('data: {'))
      .map((event) => JSON.parse(event.slice('data: '.length)) as unknown);
  }

  it('returns scripted tool calls with ids that count up across turns', async () => {
    const model = await start([
      { toolCalls: [{ name: 'queue_task', arguments: { key: 'AX-1' } }] },
      { toolCalls: [{ name: 'queue_task', arguments: { key: 'AX-2' } }] },
    ]);

    const first = await (await post(model, REQUEST)).json();
    const second = await (await post(model, REQUEST)).json();

    expect(first).toMatchObject({
      object: 'chat.completion',
      model: 'gpt-4.1',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'queue_task', arguments: '{"key":"AX-1"}' },
              },
            ],
          },
        },
      ],
    });
    expect(second).toMatchObject({ choices: [{ message: { tool_calls: [{ id: 'call_2' }] } }] });
  });

  it('returns scripted text and refusals', async () => {
    const model = await start([{ content: 'All done.' }, { refusal: 'I cannot help with that.' }]);

    expect(await (await post(model, REQUEST)).json()).toMatchObject({
      choices: [{ finish_reason: 'stop', message: { content: 'All done.', refusal: null } }],
    });
    expect(await (await post(model, REQUEST)).json()).toMatchObject({
      choices: [{ message: { content: null, refusal: 'I cannot help with that.' } }],
    });
  });

  it('reports the scripted token usage, or none', async () => {
    const model = await start([
      { content: 'a', usage: { input: 1000, output: 50 } },
      { content: 'b' },
    ]);

    expect(await (await post(model, REQUEST)).json()).toMatchObject({
      usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 },
    });
    expect(await (await post(model, REQUEST)).json()).toMatchObject({ usage: { total_tokens: 0 } });
  });

  it('streams text as server-sent events', async () => {
    const model = await start([{ content: 'Streamed.' }]);

    const response = await post(model, { ...REQUEST, stream: true });
    const chunks = await chunksOf(response);

    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(chunks).toMatchObject([
      { object: 'chat.completion.chunk', choices: [{ delta: { role: 'assistant' } }] },
      { choices: [{ delta: { content: 'Streamed.' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
    ]);
  });

  it('streams tool calls', async () => {
    const model = await start([{ toolCalls: [{ name: 'mark_ready', arguments: {} }] }]);

    const chunks = await chunksOf(await post(model, { ...REQUEST, stream: true }));

    expect(chunks.at(1)).toMatchObject({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_1', function: { name: 'mark_ready', arguments: '{}' } },
            ],
          },
        },
      ],
    });
    expect(chunks.at(-1)).toMatchObject({ choices: [{ finish_reason: 'tool_calls' }] });
  });

  it('records every request body', async () => {
    const model = await start([{ content: 'ok' }]);

    await post(model, REQUEST);

    expect(model.requests()).toEqual([{ path: '/v1/chat/completions', body: REQUEST }]);
  });

  it('answers a scripted HTTP error', async () => {
    const model = await start([{ httpError: 429, message: 'Rate limited' }]);

    const response = await post(model, REQUEST);

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { message: 'Rate limited' } });
  });

  it('answers 500 once the script runs out, so a runaway loop fails fast', async () => {
    const model = await start([{ content: 'only turn' }]);
    await post(model, REQUEST);

    expect((await post(model, REQUEST)).status).toBe(500);
    expect(model.remainingTurns).toBe(0);
  });

  it('answers 404 for any other route', async () => {
    const model = await start([]);

    const response = await fetch(`${model.url}/responses`, { method: 'POST', body: '{}' });

    expect(response.status).toBe(404);
  });
});
