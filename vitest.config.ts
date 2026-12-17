import { defineConfig } from 'vitest/config';

/** One Vitest project per test folder in tests/ (docs/TESTING.md §2). */
function suite(name: string): { test: { name: string; include: string[] } } {
  return { test: { name, include: [`tests/${name}/**/*.test.ts`] } };
}

export default defineConfig({
  test: {
    projects: [
      suite('unit'),
      suite('guardrails'),
      suite('integration'),
      suite('security'),
      // TODO: remove passWithNoTests from this project once it has tests (an empty suite must fail).
      // Vitest reads passWithNoTests only at the root, so it is the --passWithNoTests flag on the
      // test:contract script in package.json.
      suite('contract'),
      // TODO: remove passWithNoTests from this project once it has tests (an empty suite must fail).
      // It is the --passWithNoTests flag on the test:agents script in package.json.
      suite('agents'),
      // TODO: remove passWithNoTests from this project once it has tests (an empty suite must fail).
      // It is the --passWithNoTests flag on the test:e2e script in package.json.
      suite('e2e'),
      // TODO: remove passWithNoTests from this project once it has tests (an empty suite must fail).
      // It is the --passWithNoTests flag on the test:chaos script in package.json.
      suite('chaos'),
    ],
    coverage: {
      provider: 'v8',
      // Measures every file under src, including ones no test imports yet (they count as 0%),
      // so each folder threshold below covers all of its files.
      include: ['src/**/*.ts'],
      reporter: ['text', 'lcov', 'json-summary'],
      // Floors from docs/TESTING.md §3. Never lower them.
      thresholds: {
        lines: 80,
        branches: 80,
        'src/domain/**': { lines: 95, branches: 95 },
        'src/application/**': { lines: 90, branches: 90 },
        'src/infrastructure/**': { lines: 80, branches: 75 },
        'src/agents/**': { lines: 80, branches: 75 },
      },
    },
  },
});
