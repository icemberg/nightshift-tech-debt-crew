import {
  createScopedSpendBudgetedModelProvider,
  createSpendBudgetLedger,
  withSpendBudgetLedger,
  type ModelRequest,
  type ModelResponse,
} from '@future-agi/omega-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVendorModel } from '../../src/agents/vendor-model.ts';
import type { MODEL_API_KEYS } from '../../src/config/models.ts';

// The real Omega provider of each vendor on a fake fetch: nothing leaves this process.

const KEY = 'the-key-of-this-vendor';
const PRICE = { inputPerMillionUsd: 2, outputPerMillionUsd: 8 };

const ADDRESSES: Readonly<Record<keyof typeof MODEL_API_KEYS, string>> = {
  openai: 'https://api.openai.com/v1/responses',
  anthropic: 'https://api.anthropic.com/v1/messages',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
  zai: 'https://api.z.ai/api/paas/v4/chat/completions',
  sarvam: 'https://api.sarvam.ai/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  aicredits: 'https://api.aicredits.in/v1/chat/completions',
};

interface SentRequest {
  readonly url: string;
  readonly headers: string;
  readonly body: Readonly<Record<string, unknown>>;
}

function answerFor(url: string): unknown {
  if (url.endsWith('/responses')) {
    const content = [{ type: 'output_text', text: 'Done.', annotations: [] }];
    const output = [{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content }];
    const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
    return { id: 'r', object: 'response', status: 'completed', model: 'm', output, usage };
  }
  if (url.endsWith('/messages')) {
    const content = [{ type: 'text', text: 'Done.' }];
    const usage = { input_tokens: 10, output_tokens: 5 };
    return {
      id: 'm',
      type: 'message',
      role: 'assistant',
      model: 'm',
      content,
      stop_reason: 'end_turn',
      usage,
    };
  }
  const choices = [
    { index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' },
  ];
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  return { id: 'c', object: 'chat.completion', model: 'm', choices, usage };
}

/** One call under a blocking budget, as the crew makes it. */
async function callVendor(
  vendor: string,
): Promise<{ response: ModelResponse; sent: SentRequest[] }> {
  const sent: SentRequest[] = [];
  const fakeFetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = JSON.stringify(Object.fromEntries(new Headers(init?.headers)));
    const body = JSON.parse(
      typeof init?.body === 'string' ? init.body : '{}',
    ) as SentRequest['body'];
    sent.push({ url, headers, body });
    return Promise.resolve(Response.json(answerFor(url)));
  };
  const model = `${vendor}:some-model`;
  const provider = createScopedSpendBudgetedModelProvider(createVendorModel(model, KEY, fakeFetch));
  const policy = { maxRunUsd: 1, reserveOutputTokens: 8_192, priceTable: { [model]: PRICE } };
  const request: ModelRequest = {
    agent: { id: 'a', name: 'A', instructions: 'Work.', model },
    messages: [{ role: 'user', content: 'Go.' }],
    tools: [],
    modalities: ['text'],
  };
  const response = await withSpendBudgetLedger(createSpendBudgetLedger({ policy }), () =>
    provider.generate(request),
  );
  return { response, sent };
}

describe('createVendorModel', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(Object.entries(ADDRESSES))(
    'sends a call of %s to %s with its key and a capped answer',
    async (vendor, address) => {
      const { response, sent } = await callVendor(vendor);

      const [request] = sent;
      const { max_tokens, max_completion_tokens, max_output_tokens } = request?.body ?? {};
      expect(response.content).toBe('Done.');
      expect(sent).toHaveLength(1);
      expect(request?.url).toBe(address);
      expect(request?.headers).toContain(KEY);
      expect(request?.body.model).toBe('some-model');
      // Omega gives Anthropic models a limit of their own, below ours.
      const limit = vendor === 'anthropic' ? 4_096 : 8_192;
      expect(max_tokens ?? max_completion_tokens ?? max_output_tokens).toBe(limit);
    },
  );

  it('turns off what costs more or reaches the web', async () => {
    const openai = await callVendor('openai');
    const anthropic = await callVendor('anthropic');

    expect(openai.sent[0]?.body).not.toHaveProperty('service_tier');
    expect(JSON.stringify(anthropic.sent[0]?.body)).not.toMatch(/web_search|web_fetch/);
  });

  it('speaks the OpenAI tool format to aicredits, with the whole model name behind the vendor', async () => {
    const sent: unknown[] = [];
    const headers: Headers[] = [];
    const model = createVendorModel('aicredits:anthropic/claude-haiku-5.5', KEY, (_input, init) => {
      headers.push(new Headers(init?.headers));
      sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      return Promise.resolve(Response.json(answerFor('/chat/completions')));
    });

    await model.generate({
      agent: { id: 'a', name: 'A', instructions: 'Work.', model: model.id },
      messages: [
        { role: 'user', content: 'Go.' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_1', name: 'do_work', arguments: { key: 'AX-1' } }],
        },
        { role: 'tool', toolCallId: 'call_1', name: 'do_work', content: '{"ok":true}' },
      ],
      tools: [{ name: 'do_work', description: 'Work.', inputSchema: { type: 'object' } }],
      modalities: ['text'],
    });

    expect(headers[0]?.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(sent).toMatchObject([
      {
        model: 'anthropic/claude-haiku-5.5',
        tools: [{ type: 'function', function: { name: 'do_work' } }],
        messages: expect.arrayContaining([
          { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
        ]) as unknown,
      },
    ]);
    // Left out means "auto" in this format.
    expect((sent[0] as { tool_choice?: unknown }).tool_choice ?? 'auto').toBe('auto');
  });

  it('leaves the time limit and the retries of aicredits to its fetch, which may pause for an hour', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const model = createVendorModel('aicredits:openai/gpt-6-luna', KEY, async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 3_600_000));
      return calls === 1
        ? Response.json(answerFor('/chat/completions'))
        : new Response('{}', { status: 502 });
    });
    const generate = () =>
      model
        .generate({
          agent: { id: 'a', name: 'A', instructions: 'Work.', model: model.id },
          messages: [{ role: 'user', content: 'Go.' }],
          tools: [],
          modalities: ['text'],
        })
        .catch((error: unknown) => error);

    const first = generate();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(await first).toMatchObject({ content: 'Done.' });

    const second = generate();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(await second).toBeInstanceOf(Error);
    expect(calls).toBe(2);
  });

  it('refuses aicredits without that fetch, as nothing would then limit a call', () => {
    expect(() => createVendorModel('aicredits:openai/gpt-6-luna', KEY)).toThrow(TypeError);
  });

  it('names the provider after the model, which is how an agent finds it', () => {
    expect(createVendorModel('groq:openai/gpt-oss-120b', KEY).id).toBe('groq:openai/gpt-oss-120b');
  });
});
