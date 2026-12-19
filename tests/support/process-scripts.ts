import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { join } from 'node:path';

import { writeText } from './harness-fs.ts';

// Small Node scripts that ProcessRunner's tests run as child processes.

/** Prints its arguments as JSON. */
const SHOW_ARGS = 'console.log(JSON.stringify(process.argv.slice(2)));\n';

/** Prints its environment as JSON. */
const SHOW_ENV = 'console.log(JSON.stringify(process.env));\n';

/** Prints what it read from stdin once stdin ends. */
const READ_STDIN = `
let text = '';
process.stdin.on('data', (chunk) => { text += chunk; });
process.stdin.on('end', () => { console.log('stdin ended: ' + JSON.stringify(text)); });
`;

/**
 * Starts a child of its own that shares its output and connects to the port in the first argument.
 * With 'stay' it then runs for ever; with 'leave' it exits and leaves the child running. The child
 * ends when its connection does, so a test can never leak it.
 */
const TREE = `
const { spawn } = require('node:child_process');
const net = require('node:net');
const { tmpdir } = require('node:os');
const [port, mode] = process.argv.slice(2);
if (mode === 'leaf') {
  const socket = net.connect(Number(port), '127.0.0.1');
  socket.on('error', () => {});
  socket.on('close', () => { process.exit(); });
} else {
  const leave = mode === 'leave';
  // Not the test's own folder: Windows cannot delete a folder a process still works in.
  const options = { cwd: tmpdir(), stdio: 'inherit', detached: leave, windowsHide: true };
  const leaf = spawn(process.execPath, [__filename, port, 'leaf'], options);
  if (leave) {
    leaf.unref();
  } else {
    setInterval(() => {}, 1000);
  }
}
`;

/**
 * Connects to the port in the first argument and runs for ever. With 'obey' it prints the signal that
 * asks it to stop and exits; with 'ignore' it carries on.
 */
const SIGNALS = `
const net = require('node:net');
const [port, mode] = process.argv.slice(2);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (mode === 'obey') {
      console.log('stopped by ' + signal);
      process.exit(130);
    }
  });
}
net.connect(Number(port), '127.0.0.1').on('error', () => {});
setInterval(() => {}, 1000);
`;

const SCRIPTS = new Map([
  ['show-args', SHOW_ARGS],
  ['show-env', SHOW_ENV],
  ['read-stdin', READ_STDIN],
  ['tree', TREE],
  ['signals', SIGNALS],
] as const);

export type ScriptName = 'show-args' | 'show-env' | 'read-stdin' | 'tree' | 'signals';

/** Writes the script into the folder and returns its path. */
export function writeScript(folder: string, name: ScriptName): string {
  const path = join(folder, `${name}.cjs`);
  writeText(path, SCRIPTS.get(name) ?? '');
  return path;
}

/** A loopback TCP server that tells when the first process to connect has come and gone. */
export class ConnectionWatcher {
  public readonly port: string;
  public readonly firstConnected: Promise<void>;
  /** Resolves when the first connection closes, which the OS does when its process ends. */
  public readonly firstConnectionClosed: Promise<void>;
  readonly #server: Server;
  readonly #sockets: Socket[] = [];

  private constructor(server: Server) {
    this.#server = server;
    this.port = String((server.address() as AddressInfo).port);
    this.firstConnected = new Promise((resolve) => {
      server.once('connection', () => {
        resolve();
      });
    });
    this.firstConnectionClosed = new Promise((resolve) => {
      server.on('connection', (socket) => {
        this.#sockets.push(socket);
        // A killed process resets its connection; 'close' follows and is what counts.
        socket.on('error', () => undefined);
        socket.once('close', () => {
          resolve();
        });
        socket.resume();
      });
    });
  }

  public static async start(): Promise<ConnectionWatcher> {
    const server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    return new ConnectionWatcher(server);
  }

  /** Closes every connection, which also ends the processes holding them. */
  public async close(): Promise<void> {
    for (const socket of this.#sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
  }
}
