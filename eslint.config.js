import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import security from 'eslint-plugin-security';
import tseslint from 'typescript-eslint';

import { layerRules } from './eslint/layer-rules.js';

// Tool config files must use a default export.
const CONFIG_FILES = ['eslint.config.js', 'vitest.config.ts'];

export default defineConfig(
  globalIgnores(['coverage/', 'runs/', '.tirion/', '.agents/', '.claude/', '.omega/']),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  security.configs.recommended,
  {
    name: 'night-shift/code',
    files: ['**/*.{ts,js}'],
    ignores: CONFIG_FILES,
    rules: {
      'no-console': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: 'ExportDefaultDeclaration', message: 'Use named exports only (AGENTS.md).' },
      ],
    },
  },
  {
    name: 'night-shift/typescript',
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },
  {
    name: 'night-shift/size',
    files: ['src/**/*.ts'],
    rules: {
      'max-depth': ['error', 3],
      'max-lines': ['error', { max: 250, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['error', { max: 30, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    name: 'night-shift/tests',
    files: ['tests/**/*.ts'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    name: 'night-shift/cli',
    files: ['src/bootstrap/main.ts'],
    rules: { 'no-console': 'off' },
  },
  layerRules,
  {
    name: 'night-shift/javascript',
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
);
