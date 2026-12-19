import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readSourcesUnder, readText } from '../support/harness-fs.ts';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
const CONTAINER = readText(
  fileURLToPath(new URL('../../src/bootstrap/container.ts', import.meta.url)),
);

/** The classes in src/infrastructure that stand behind an interface: the adapters. */
function adapterClasses(): readonly string[] {
  return readSourcesUnder(`${SRC}infrastructure`)
    .flatMap((source) => [...source.matchAll(/\bexport class (\w+) implements /g)])
    .map((match) => match[1] ?? '');
}

describe('the composition root', () => {
  it.each(adapterClasses())('%s is built in container.ts and nowhere else', (adapter) => {
    const builders = readSourcesUnder(SRC).filter((source) => source.includes(`new ${adapter}(`));

    expect(builders).toEqual([CONTAINER]);
  });
});
