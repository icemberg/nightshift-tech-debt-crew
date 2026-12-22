import { describe, expect, it } from 'vitest';

import {
  DISPUTE_PHRASES,
  markDispute,
  UNVERIFIED_DISPUTE,
} from '../../../src/domain/policies/disputed-finding.ts';
import { nightTasks } from '../../support/night-fixture.ts';

describe('markDispute', () => {
  it('marks a reason whose author says that it disputes the finding', () => {
    expect(markDispute('The zone is fine.', true)).toBe(`${UNVERIFIED_DISPUTE} The zone is fine.`);
  });

  it.each(DISPUTE_PHRASES)('marks a reason that says %j, whatever its author says', (phrase) => {
    expect(markDispute(`I think: ${phrase}.`, false)).toContain(UNVERIFIED_DISPUTE);
    expect(markDispute(`I think: ${phrase.toUpperCase()}.`, false)).toContain(UNVERIFIED_DISPUTE);
  });

  it.each(['a false-positive', 'a false\npositive', 'the premise doesn\u2019t hold'])(
    'sees through another spelling: %j',
    (reason) => {
      expect(markDispute(reason, false)).toContain(UNVERIFIED_DISPUTE);
    },
  );

  it('leaves any other reason as it is', () => {
    expect(markDispute('Needs a design decision.', false)).toBe('Needs a design decision.');
  });

  it('marks a reason once', () => {
    const once = markDispute('A false positive.', true);

    expect(markDispute(once, true)).toBe(once);
  });

  it('marks the three answers of the first night that called a wrong zone valid, and no other', () => {
    const reasons = nightTasks()
      .filter(({ status }) => status === 'NEEDS_HUMAN')
      .map(({ lastFeedback = '' }) => lastFeedback);

    const marked = reasons.filter((reason) => markDispute(reason, false) !== reason);

    expect(reasons).toHaveLength(5);
    expect(marked).toHaveLength(3);
    expect(marked.every((reason) => /valid (?:Java time|IANA) zone/.test(reason))).toBe(true);
  });
});
