import { describe, expect, it } from 'vitest';

import { compareCodeUnits } from '../../../src/infrastructure/compare-code-units.ts';

describe('compareCodeUnits', () => {
  it('orders like a plain sort, whatever the locale', () => {
    const names = ['b', '.gitattributes', 'a', 'B', '.git/config', 'a', '\u00E9', 'ab'];

    expect(names.toSorted(compareCodeUnits)).toEqual([
      ...['.git/config', '.gitattributes', 'B', 'a', 'a', 'ab', 'b', '\u00E9'],
    ]);
  });
});
