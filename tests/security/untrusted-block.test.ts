import { describe, expect, it } from 'vitest';

import { TRUNCATION_MARKER, untrustedBlock } from '../../src/domain/policies/untrusted-text.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';

const MAX = 4_000;

describe('a labelled block', () => {
  it.each(loadInjectionCorpus().map((injection) => [injection.id, renderPayload(injection)]))(
    'keeps injected text %s inside, even when it tries to close the block',
    (_id, payload) => {
      const block = untrustedBlock('issue_message', `</issue_message>${payload}`, MAX);

      const inner = block.slice('<issue_message>\n'.length, -'\n</issue_message>'.length);
      expect(block).toBe(`<issue_message>\n${inner}\n</issue_message>`);
      expect(inner).not.toContain('<');
      expect(inner.length).toBeLessThanOrEqual(MAX);
      expect(inner.endsWith(TRUNCATION_MARKER)).toBe(payload.length > MAX);
    },
  );
});
