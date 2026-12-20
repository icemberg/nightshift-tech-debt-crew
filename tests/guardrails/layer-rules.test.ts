import { ESLint, type Linter } from 'eslint';
import { parser } from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';

import { layerRules } from '../../eslint/layer-rules.js';

const LAYER_RULE_IDS: ReadonlySet<string> = new Set([
  'no-restricted-imports',
  'no-restricted-globals',
  '@typescript-eslint/no-restricted-imports',
]);

const DOMAIN = 'src/domain/policies/limits.ts';
const APPLICATION = 'src/application/use-cases/fix-issue.ts';
const INFRASTRUCTURE = 'src/infrastructure/git/workspace.ts';
const AGENTS = 'src/agents/crew.ts';
const CONFIG = 'src/config/schema.ts';

const layerLinter = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{ files: ['**/*.ts'], languageOptions: { parser } }, ...layerRules],
});

/** Lints in-memory code as if it lived at filePath; returns only layer-rule messages. */
async function layerViolations(filePath: string, code: string): Promise<readonly string[]> {
  const [result] = await layerLinter.lintText(code, { filePath });
  const messages = result?.messages ?? [];
  if (messages.some((message) => message.fatal === true)) {
    throw new Error(`could not parse the snippet for ${filePath}`);
  }
  return messages
    .filter((message) => message.ruleId !== null && LAYER_RULE_IDS.has(message.ruleId))
    .map((message) => message.message);
}

const FORBIDDEN = [
  ['domain -> infrastructure', DOMAIN, "import { x } from '../../infrastructure/git/x.ts';"],
  ['domain -> node:fs', DOMAIN, "import { readFileSync } from 'node:fs';"],
  ['domain -> zod', DOMAIN, "import { z } from 'zod';"],
  ['domain -> config', DOMAIN, "import { x } from '../../config/schema.ts';"],
  ['process.env in domain', DOMAIN, 'export const home = process.env.HOME;'],
  ['fetch in domain', DOMAIN, 'export const get = fetch;'],
  ['application -> infrastructure', APPLICATION, "import { x } from '../../infrastructure/x.ts';"],
  ['application -> node:child_process', APPLICATION, "import { x } from 'node:child_process';"],
  ['application -> fs/promises', APPLICATION, "import { readFile } from 'fs/promises';"],
  ['application -> Omega', APPLICATION, "import { tool } from '@future-agi/omega-sdk';"],
  ['process.env in application', APPLICATION, 'export const home = process.env.HOME;'],
  ['infrastructure -> agents', INFRASTRUCTURE, "import { x } from '../../agents/crew.ts';"],
  [
    'infrastructure -> application value',
    INFRASTRUCTURE,
    "import { x } from '../../application/x.ts';",
  ],
  ['agents -> infrastructure', AGENTS, "import { x } from '../infrastructure/git/x.ts';"],
  ['config -> application', CONFIG, "import { x } from '../application/dto/x.ts';"],
  ['the @omega scope', 'tests/unit/example.test.ts', "import { x } from '@omega/core';"],
] as const;

const ALLOWED = [
  ['domain -> domain', DOMAIN, "import { x } from '../model/task.ts';"],
  ['domain -> sibling', DOMAIN, "import { x } from './spec.ts';"],
  ['application -> domain', APPLICATION, "import { x } from '../../domain/model/task.ts';"],
  [
    'infrastructure -> application type',
    INFRASTRUCTURE,
    "import type { X } from '../../application/x.ts';",
  ],
  [
    'infrastructure -> node:child_process',
    INFRASTRUCTURE,
    "import { x } from 'node:child_process';",
  ],
  ['agents -> Omega', AGENTS, "import { tool } from '@future-agi/omega-sdk';"],
  ['config -> zod', CONFIG, "import { z } from 'zod';"],
  ['config -> domain', CONFIG, "import { x } from '../domain/errors.ts';"],
] as const;

describe('layer rules', () => {
  it.each(FORBIDDEN)('refuse %s', async (_case, filePath, code) => {
    expect(await layerViolations(filePath, code)).not.toEqual([]);
  });

  it.each(ALLOWED)('allow %s', async (_case, filePath, code) => {
    expect(await layerViolations(filePath, code)).toEqual([]);
  });
});

describe('the project ESLint config', () => {
  const LAYERS = ['domain', 'application', 'infrastructure', 'agents', 'config'];
  const projectLinter = new ESLint();

  // ESLint reads the config, with the whole type-checked rule set, at the first call. On a busy machine
  // that alone takes longer than a test may, so it happens here, once, with a limit of its own.
  beforeAll(async () => {
    await projectLinter.calculateConfigForFile('src/domain/example.ts');
  }, 60_000);

  function restrictedImports(config: Linter.Config | undefined): unknown {
    const setting: unknown = config?.rules?.['no-restricted-imports'];
    return Array.isArray(setting) ? setting.slice(1) : undefined;
  }

  it.each(LAYERS)('applies the %s layer rules', async (layer) => {
    const expected = layerRules.find((config) => config.name === `layers/${layer}`);
    const filePath = `src/${layer}/example.ts`;
    const actual = (await projectLinter.calculateConfigForFile(filePath)) as Linter.Config;

    expect(restrictedImports(expected)).toBeDefined();
    expect(restrictedImports(actual)).toEqual(restrictedImports(expected));
  });
});
