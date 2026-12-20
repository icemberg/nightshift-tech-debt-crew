import { chatCompletionsModel } from '@future-agi/omega-core';

import { createAicreditsModel, type ModelFactory } from '../../src/agents/vendor-model.ts';
import type { Platform } from '../../src/bootstrap/container.ts';
import { isAicreditsModel } from '../../src/config/models.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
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
}

/** The real process runner with fake tools, a clock that never sleeps, a stub SonarQube and model. */
export function testPlatform(options: TestPlatformOptions): Platform {
  const runner = new ProcessRunner({ env: options.env });
  return {
    runner: {
      run: (request) => runner.run({ ...request, env: { ...request.env, ...options.extraEnv } }),
    },
    clock: new FixedClock(),
    sonarUrl: options.sonarUrl,
    aicreditsUrl: options.modelUrl,
    createModel: scriptedModelAt(options.modelUrl),
    recoverStaleAfterMs: 500,
  };
}
