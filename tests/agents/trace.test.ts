import { join } from 'node:path';

import type { JsonObject, TraceEvent } from '@future-agi/omega-core';
import { afterEach, describe, expect, it } from 'vitest';

import { nightTrace } from '../../src/agents/trace.ts';
import { toLogValue } from '../../src/infrastructure/logging/log-value.ts';
import { SecretRedactor } from '../../src/infrastructure/logging/secret-redactor.ts';
import { canaryMarker } from '../support/canary-secrets.ts';
import { readText } from '../support/harness-fs.ts';
import { TempFolders } from '../support/temp-folders.ts';

function event(data: JsonObject): TraceEvent {
  const timestamp = '2026-01-01T22:00:00.000Z';
  return { id: 'e1', traceId: 't1', runId: 'r1', kind: 'run.started', timestamp, data };
}

describe('nightTrace', () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  it('writes every event to the file as a JSON array, without secrets', async () => {
    const secret = canaryMarker('trace');
    const redactor = new SecretRedactor([secret]);
    const file = join(folders.create('trace'), 'night', 'omega-trace.json');
    const trace = nightTrace(file, (data) => toLogValue(data, redactor) as JsonObject);

    await trace.record(event({ agentId: 'scout' }));
    await trace.record(event({ content: `the key is ${secret}` }));

    const text = readText(file);
    expect(JSON.parse(text)).toMatchObject([
      { kind: 'run.started', data: { agentId: 'scout' } },
      { data: { content: 'the key is [redacted]' } },
    ]);
    expect(text).not.toContain(secret);
  });
});
