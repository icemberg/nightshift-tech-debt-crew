import { chatCompletionsModel } from '@future-agi/omega-core';

import { createAicreditsModel, type ModelFactory } from '../../src/agents/vendor-model.ts';
import type { Platform } from '../../src/bootstrap/platform.ts';
import { ShutDown } from '../../src/bootstrap/shut-down.ts';
import { isAicreditsModel } from '../../src/config/models.ts';
import type { HttpSender } from '../../src/infrastructure/http/http-client.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { FakeHttpSender } from './fakes/fake-http-sender.ts';
import { FixedClock } from './fakes/fixed-clock.ts';

// Erasable TypeScript only: shift-process.ts runs it with plain node.

/** The real Omega client, pointed at a scripted model. For aicredits it is the one the crew uses. */
export function scriptedModelAt(modelUrl: string): ModelFactory {
  return (model, apiKey, fetchModel) =>
    isAicreditsModel(model)
      ? createAicreditsModel(model, apiKey, fetchModel, modelUrl)
      : chatCompletionsModel({
          id: model,
          model: model.slice(model.indexOf(':') + 1),
          baseUrl: modelUrl,
          apiKey,
          retry: false,
        });
}

export interface TestPlatformOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** What every child process gets on top: the fake tools. */
  readonly extraEnv: Readonly<Record<string, string>>;
  readonly sonarUrl: string;
  readonly modelUrl: string;
  /** Takes the messages to Discord. By default they go nowhere. */
  readonly sender?: HttpSender;
  /** Ends the process after a stop. By default nothing does: the process is the one of the tests. */
  readonly exit?: (code: number) => void;
}

/** The real process runner with fake tools, a clock that never sleeps, a stub SonarQube and model. */
export function testPlatform(options: TestPlatformOptions): Platform {
  const runner = new ProcessRunner({ env: options.env });
  const exit = options.exit ?? (() => undefined);
  return {
    shutDown: new ShutDown((signal) => runner.stopAll(signal), exit),
    isOnMainsPower: () => Promise.resolve(true),
    program: {
      os: process.platform,
      node: process.execPath,
      args: [],
      script: 'main.ts',
      folder: process.cwd(),
    },
    runner: {
      run: (request) => runner.run({ ...request, env: { ...request.env, ...options.extraEnv } }),
    },
    clock: new FixedClock(),
    timeZone: 'Asia/Kolkata',
    sender: options.sender ?? new FakeHttpSender(),
    sonarUrl: options.sonarUrl,
    aicreditsUrl: options.modelUrl,
    createModel: scriptedModelAt(options.modelUrl),
    recoverStaleAfterMs: 500,
  };
}
