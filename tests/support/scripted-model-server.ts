import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { closeServer, listenOnLoopback, readBody, sendJson } from './http-stub.ts';

export interface ScriptedToolCall {
  readonly name: string;
  readonly arguments: unknown;
}

/** The tokens a reply says it used; none when a turn names none, so most runs cost nothing. */
export interface ScriptedUsage {
  readonly input: number;
  readonly output: number;
}

/** One model reply: tool calls, text, a refusal, or an HTTP error. Each may come with extra headers. */
export type ScriptedTurn = { readonly headers?: Readonly<Record<string, string>> } & (
  | { readonly toolCalls: readonly ScriptedToolCall[]; readonly usage?: ScriptedUsage }
  | { readonly content: string; readonly usage?: ScriptedUsage }
  | { readonly refusal: string; readonly usage?: ScriptedUsage }
  | { readonly httpError: number; readonly message?: string }
);

/** Fixed turns, each used once, or a function that answers each request body by what it says. */
export type ModelScript = readonly ScriptedTurn[] | ((body: unknown) => ScriptedTurn);

export interface RecordedModelRequest {
  readonly path: string;
  /** The request body as sent: model, messages, tools, stream. */
  readonly body: unknown;
}

interface WireToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}

interface AssistantReply {
  readonly content: string | null;
  readonly refusal: string | null;
  readonly toolCalls: readonly WireToolCall[];
  readonly usage: ScriptedUsage;
}

const COMPLETIONS_PATH = '/v1/chat/completions';
const CREDITS_PATH = '/v1/credits';

/**
 * An OpenAI-compatible Chat Completions stub. Each request takes the next scripted turn, so agent
 * runs are deterministic and free. Tool call ids count up from `call_1`. Once the script is used
 * up it answers 500, so a runaway agent loop fails fast. It also plays the credits endpoint of aicredits.
 */
export class ScriptedModelServer {
  /** The base URL to give an OpenAI client (ends with `/v1`). */
  public readonly url: string;
  private readonly server: Server;
  private readonly turns: ScriptedTurn[];
  private readonly answer: ((body: unknown) => ScriptedTurn) | undefined;
  private readonly received: RecordedModelRequest[] = [];
  private readonly creditsKeys: string[] = [];
  private credits: readonly [status: number, body: unknown] = creditsOf(99.99);
  private toolCallCount = 0;

  private constructor(server: Server, origin: string, script: ModelScript) {
    this.server = server;
    this.url = `${origin}/v1`;
    this.turns = typeof script === 'function' ? [] : [...script];
    this.answer = typeof script === 'function' ? script : undefined;
  }

  public static async start(script: ModelScript): Promise<ScriptedModelServer> {
    const { server, origin } = await listenOnLoopback();
    const stub = new ScriptedModelServer(server, origin, script);
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      stub.respond(request, response).catch((error: unknown) => {
        response.destroy(error instanceof Error ? error : undefined);
      });
    });
    return stub;
  }

  public requests(): readonly RecordedModelRequest[] {
    return [...this.received];
  }

  /** The wallet holds this many rupees from now on. */
  public setBalance(rupees: number): void {
    this.credits = creditsOf(rupees);
  }

  /** The credits endpoint answers exactly this from now on. */
  public answerCredits(status: number, body: unknown): void {
    this.credits = [status, body];
  }

  /** The Authorization header of each request for the credits. */
  public creditsRequests(): readonly string[] {
    return [...this.creditsKeys];
  }

  public get remainingTurns(): number {
    return this.turns.length;
  }

  public close(): Promise<void> {
    return closeServer(this.server);
  }

  private async respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const text = await readBody(request);
    const path = new URL(request.url ?? '/', this.url).pathname;
    if (request.method === 'GET' && path === CREDITS_PATH) {
      this.creditsKeys.push(request.headers.authorization ?? '');
      sendJson(response, ...this.credits);
      return;
    }
    if (request.method !== 'POST' || path !== COMPLETIONS_PATH) {
      sendJson(response, 404, apiError(`Unknown route ${path}`, 'invalid_request_error'));
      return;
    }
    const body = parseJson(text);
    this.received.push(Object.freeze({ path, body }));
    const turn = this.answer?.(body) ?? this.turns.shift();
    if (turn === undefined) {
      sendJson(response, 500, apiError('The model script has no turns left', 'server_error'));
      return;
    }
    for (const [name, value] of Object.entries(turn.headers ?? {})) {
      response.setHeader(name, value);
    }
    if ('httpError' in turn) {
      sendJson(
        response,
        turn.httpError,
        apiError(turn.message ?? 'Scripted error', 'server_error'),
      );
      return;
    }
    const reply = this.replyFor(turn);
    const id = `chatcmpl-scripted-${String(this.received.length)}`;
    if (isStreamRequest(body)) {
      stream(response, id, modelOf(body), reply);
    } else {
      sendJson(response, 200, completion(id, modelOf(body), reply));
    }
  }

  private replyFor(turn: Exclude<ScriptedTurn, { httpError: number }>): AssistantReply {
    const usage = turn.usage ?? { input: 0, output: 0 };
    if ('toolCalls' in turn) {
      const toolCalls = turn.toolCalls.map((call) => this.wireToolCall(call));
      return { content: null, refusal: null, toolCalls, usage };
    }
    if ('refusal' in turn) {
      return { content: null, refusal: turn.refusal, toolCalls: [], usage };
    }
    return { content: turn.content, refusal: null, toolCalls: [], usage };
  }

  private wireToolCall(call: ScriptedToolCall): WireToolCall {
    this.toolCallCount += 1;
    return {
      id: `call_${String(this.toolCallCount)}`,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    };
  }
}

function completion(id: string, model: string, reply: AssistantReply): unknown {
  const toolCalls = reply.toolCalls.length > 0 ? { tool_calls: reply.toolCalls } : {};
  return {
    id,
    object: 'chat.completion',
    created: 0,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.content,
          refusal: reply.refusal,
          ...toolCalls,
        },
        logprobs: null,
        finish_reason: finishReason(reply),
      },
    ],
    usage: {
      prompt_tokens: reply.usage.input,
      completion_tokens: reply.usage.output,
      total_tokens: reply.usage.input + reply.usage.output,
    },
  };
}

/** Sends the reply as Server-Sent Events: a role chunk, the content, the finish, then [DONE]. */
function stream(response: ServerResponse, id: string, model: string, reply: AssistantReply): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const deltas: unknown[] = [{ role: 'assistant', content: '' }];
  if (reply.content !== null) {
    deltas.push({ content: reply.content });
  }
  if (reply.refusal !== null) {
    deltas.push({ refusal: reply.refusal });
  }
  if (reply.toolCalls.length > 0) {
    deltas.push({ tool_calls: reply.toolCalls.map((call, index) => ({ index, ...call })) });
  }
  const chunk = (delta: unknown, finish: string | null): string =>
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  for (const delta of deltas) {
    response.write(chunk(delta, null));
  }
  response.write(chunk({}, finishReason(reply)));
  response.end('data: [DONE]\n\n');
}

function finishReason(reply: AssistantReply): string {
  return reply.toolCalls.length > 0 ? 'tool_calls' : 'stop';
}

function creditsOf(rupees: number): readonly [status: number, body: unknown] {
  return [200, { data: { total_credits: rupees / 91, total_usage: 0, credits_inr: rupees } }];
}

function apiError(message: string, type: string): unknown {
  return { error: { message, type } };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function modelOf(body: unknown): string {
  return typeof body === 'object' &&
    body !== null &&
    'model' in body &&
    typeof body.model === 'string'
    ? body.model
    : 'scripted-model';
}

function isStreamRequest(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'stream' in body && body.stream === true;
}
