import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { systemErrorCode } from '../system-error.ts';

/** A pipe on Windows, else a socket in the temp folder, whose path has a length limit. */
export const CHANNEL_PATH = /[/\\]nightshift-[0-9a-f]{32}(?:\.sock)?$/;

/** The secret of one shift: 32 random bytes in hex. */
export const TOKEN = /^[0-9a-f]{64}$/;

/** GONE: nobody is there, or not the shift with this token. SILENT: someone is, but does not answer. */
export type ChannelAnswer = 'ANSWERED' | 'GONE' | 'SILENT';

export interface ChannelRequest {
  readonly token: string;
  readonly ask: 'ping' | 'stop';
}

const ANSWER = 'ok';
const ANSWER_WITHIN_MS = 5_000;
const MAX_REQUEST_CHARS = 1_000;
const GONE_CODES: ReadonlySet<string | undefined> = new Set([
  ...['ENOENT', 'ECONNREFUSED'],
  // It hung up on a wrong token, or died while it was asked.
  ...['ECONNRESET', 'EPIPE'],
]);

export function newChannelPath(): string {
  const name = `nightshift-${randomBytes(16).toString('hex')}`;
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
}

/** How a running shift answers other processes on this machine. The system closes it with the process. */
export class LockChannel {
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();

  private constructor(token: string, onStopAsked: () => void) {
    this.#server = createServer((socket) => {
      this.#sockets.add(socket);
      socket.once('close', () => this.#sockets.delete(socket));
      answerOn(socket, token, onStopAsked);
    });
  }

  public static async open(
    path: string,
    token: string,
    onStopAsked: () => void,
  ): Promise<LockChannel> {
    const channel = new LockChannel(token, onStopAsked);
    channel.#server.listen(path);
    await once(channel.#server, 'listening');
    return channel;
  }

  public async close(): Promise<void> {
    const closed = once(this.#server, 'close');
    this.#server.close();
    this.#sockets.forEach((socket) => socket.destroy());
    await closed;
  }
}

function answerOn(socket: Socket, token: string, onStopAsked: () => void): void {
  let text = '';
  const hangUp = (): void => {
    socket.destroy();
  };
  socket.setEncoding('utf8');
  socket.setTimeout(ANSWER_WITHIN_MS, hangUp);
  // The other side has gone: there is nobody left to answer.
  socket.on('error', hangUp);
  socket.on('data', (chunk: string) => {
    text += chunk;
    if (!text.includes('\n') && text.length <= MAX_REQUEST_CHARS) {
      return;
    }
    const ask = requestIn(text, token);
    if (ask === undefined) {
      hangUp();
      return;
    }
    socket.end(`${ANSWER}\n`);
    if (ask === 'stop') {
      tryTo(onStopAsked);
    }
  });
}

/** An error in the handler of a socket would end the whole shift. */
function tryTo(stop: () => void): void {
  try {
    stop();
  } catch {
    // The shift goes on, so the other process sees that it does not let go, and says so (NO_ANSWER).
  }
}

/** What is asked, or undefined for anything without the right token. */
function requestIn(text: string, token: string): 'ping' | 'stop' | undefined {
  const [ask, given = ''] = text.trimEnd().split(' ');
  // timingSafeEqual throws unless both have as many bytes, and only this format promises that.
  const isRight = TOKEN.test(given) && timingSafeEqual(Buffer.from(given), Buffer.from(token));
  return isRight && (ask === 'ping' || ask === 'stop') ? ask : undefined;
}

/** Asks the shift behind a channel something. Never throws: no answer is an answer too. */
export function askChannel(
  path: string,
  { token, ask }: ChannelRequest,
  withinMs = ANSWER_WITHIN_MS,
): Promise<ChannelAnswer> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    let answer = '';
    const finish = (result: ChannelAnswer): void => {
      socket.destroy();
      resolve(result);
    };
    socket.setEncoding('utf8');
    socket.setTimeout(withinMs, () => {
      finish('SILENT');
    });
    socket.once('connect', () => socket.write(`${ask} ${token}\n`));
    socket.on('data', (chunk: string) => {
      answer += chunk;
    });
    socket.once('error', (error) => {
      // Any other error, such as no permission, does not say that nobody is there.
      finish(GONE_CODES.has(systemErrorCode(error)) ? 'GONE' : 'SILENT');
    });
    socket.once('close', () => {
      finish(answer.trim() === ANSWER ? 'ANSWERED' : 'GONE');
    });
  });
}
