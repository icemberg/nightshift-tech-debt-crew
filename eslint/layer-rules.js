import { builtinModules } from 'node:module';

import tseslint from 'typescript-eslint';

// Single source of truth for the layer rules in ARCHITECTURE.md §3 and AGENTS.md.
// tests/guardrails/layer-rules.test.ts proves each rule refuses what it must.

/** @typedef {{ regex: string, message: string }} ImportBan */

/** @param {string} text */
function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NODE_BUILTIN = `^(?:node:|(?:${builtinModules.map(escapeRegex).join('|')})(?:/|$))`;

/** @type {ImportBan} */
const OMEGA_SCOPE = {
  regex: '^@omega/',
  message: 'Never use the @omega npm scope; Omega is @future-agi/* (AGENTS.md).',
};

/**
 * @param {string} layer
 * @param {readonly string[]} targets
 * @returns {ImportBan[]}
 */
function layerBans(layer, targets) {
  return targets.map((target) => ({
    regex: `(?:^|/)${target}(?:/|$)`,
    message: `${layer} must not import ${target} (ARCHITECTURE.md §3).`,
  }));
}

/** @param {readonly ImportBan[]} bans */
function restrictImports(bans) {
  return ['error', { patterns: [OMEGA_SCOPE, ...bans] }];
}

const NO_IO_GLOBALS = [
  'error',
  ...['process', 'fetch', 'require', 'Buffer'].map((name) => ({
    name,
    message: `${name} is I/O; domain and application stay pure (AGENTS.md).`,
  })),
];

/** @type {import('eslint').Linter.Config[]} */
export const layerRules = [
  {
    name: 'layers/everywhere',
    files: ['**/*.{ts,js}'],
    rules: { 'no-restricted-imports': restrictImports([]) },
  },
  {
    name: 'layers/domain',
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictImports([
        {
          regex: '^(?!\\.\\.?/)',
          message: 'domain imports only other domain files: no packages, no Node modules.',
        },
        ...layerBans('domain', ['application', 'infrastructure', 'agents', 'bootstrap', 'config']),
      ]),
      'no-restricted-globals': NO_IO_GLOBALS,
    },
  },
  {
    name: 'layers/application',
    files: ['src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictImports([
        { regex: NODE_BUILTIN, message: 'application does no I/O: no Node built-in modules.' },
        { regex: '^@future-agi/', message: 'application must not import Omega; agents wrap it.' },
        ...layerBans('application', ['infrastructure', 'agents', 'bootstrap', 'config']),
      ]),
      'no-restricted-globals': NO_IO_GLOBALS,
    },
  },
  {
    name: 'layers/infrastructure',
    files: ['src/infrastructure/**/*.ts'],
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      'no-restricted-imports': restrictImports(
        layerBans('infrastructure', ['agents', 'bootstrap']),
      ),
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/application', '**/application/**'],
              allowTypeImports: true,
              message: 'infrastructure may import application types only (ARCHITECTURE.md §3).',
            },
          ],
        },
      ],
    },
  },
  {
    name: 'layers/agents',
    files: ['src/agents/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictImports(
        layerBans('agents', ['infrastructure', 'bootstrap']),
      ),
    },
  },
  {
    name: 'layers/config',
    files: ['src/config/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictImports(
        layerBans('config', ['application', 'infrastructure', 'agents', 'bootstrap']),
      ),
    },
  },
];
