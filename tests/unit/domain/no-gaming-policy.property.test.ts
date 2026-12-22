import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { FixGamingError } from '../../../src/domain/errors.ts';
import { NoGamingPolicy } from '../../../src/domain/policies/no-gaming-policy.ts';
import { changedFile } from '../../support/diff.ts';
import { fixContext } from '../../support/test-diffs.ts';

const policy = new NoGamingPolicy();
const CONTEXT = fixContext('src/main/java/F0.java');

const markers = fc.oneof(
  fc.mixedCase(fc.constant('NOSONAR')),
  fc.mixedCase(fc.constant('@SuppressWarnings')),
  fc.mixedCase(fc.constant('@SuppressFBWarnings')),
);

/** Added lines per file: at least one file, any number of lines, any text. */
const addedLinesPerFile = fc.array(
  fc.array(fc.string({ unit: 'binary', maxLength: 40 }), { maxLength: 5 }),
  { minLength: 1, maxLength: 5 },
);

function pathOf(index: number): string {
  return `src/main/java/F${String(index)}.java`;
}

/** The lines with the marker inserted into one of them (a line is added if there is none). */
function plant(lines: readonly string[], lineIndex: number, position: number, marker: string) {
  const base = lines.length === 0 ? [''] : lines;
  const target = lineIndex % base.length;
  return base.map((line, index) => {
    if (index !== target) {
      return line;
    }
    const at = position % (line.length + 1);
    return `${line.slice(0, at)}${marker}${line.slice(at)}`;
  });
}

describe('no-gaming properties', () => {
  it('rejects any suppression marker added anywhere in any added line', async () => {
    await fc.assert(
      fc.property(
        addedLinesPerFile,
        fc.nat(),
        fc.nat(),
        fc.nat(),
        markers,
        (linesPerFile, fileIndex, lineIndex, position, marker) => {
          const target = fileIndex % linesPerFile.length;
          const files = linesPerFile.map((lines, index) =>
            changedFile(pathOf(index), {
              addedLines: index === target ? plant(lines, lineIndex, position, marker) : lines,
            }),
          );

          const violations = policy.check({ files }, CONTEXT);

          expect(
            violations.some((v) => v.rule === 'SUPPRESSION_ADDED' && v.path === pathOf(target)),
          ).toBe(true);
          expect(() => {
            policy.assertWithin({ files }, CONTEXT);
          }).toThrow(FixGamingError);
        },
      ),
    );
  });
});
