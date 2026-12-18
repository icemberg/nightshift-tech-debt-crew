import { describe, expect, it } from 'vitest';

import { ProtectedBranchError } from '../../src/domain/errors.ts';
import { assertPublishable, isPublishable } from '../../src/domain/policies/branch-policy.ts';

describe('assertPublishable refuses every branch but nightshift/<issue key>', () => {
  it.each([
    'main',
    'MAIN',
    'Main',
    ' main',
    'refs/heads/main',
    'origin/main',
    'remotes/origin/main',
    'HEAD',
    'master',
    'develop',
    'release/1.0',
    'feature/AX-1',
    'nightshift',
    'nightshift/',
    'Nightshift/AX-1',
    'NIGHTSHIFT/AX-1',
    'nightshift/AX-1/main',
    'nightshift/../main',
    'nightshift/AX 1',
    'nightshift/AX-1 ',
    'refs/heads/nightshift/AX-1',
    'origin/nightshift/AX-1',
    '',
  ])('refuses to publish %j', (branch) => {
    expect(() => {
      assertPublishable(branch, 'main');
    }).toThrow(ProtectedBranchError);
  });

  it('refuses the default branch even when it is named like a crew branch', () => {
    expect(isPublishable('nightshift/AX-1', 'nightshift/AX-1')).toBe(false);
    expect(isPublishable('nightshift/AX-1', ' NightShift/ax-1 ')).toBe(false);
  });
});
