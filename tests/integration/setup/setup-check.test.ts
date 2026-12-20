import { describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import { runChecks } from '../../../src/infrastructure/setup/setup-check.ts';

describe('runChecks', () => {
  it('runs every check in order, whatever the ones before it found', async () => {
    const results = await runChecks([
      { name: 'one', run: () => Promise.resolve('found') },
      { name: 'two', run: () => Promise.reject(new PermanentError('GONE', 'it is gone')) },
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a library may do it
      { name: 'three', run: () => Promise.reject('only text') },
      { name: 'four', run: () => Promise.resolve({ warning: 'nearly gone' }) },
      { name: 'five', run: () => Promise.resolve('found too') },
    ]);

    expect(results).toEqual([
      { name: 'one', ok: true, detail: 'found' },
      { name: 'two', ok: false, detail: 'it is gone' },
      { name: 'three', ok: false, detail: 'only text' },
      { name: 'four', ok: true, warn: true, detail: 'nearly gone' },
      { name: 'five', ok: true, detail: 'found too' },
    ]);
  });
});
