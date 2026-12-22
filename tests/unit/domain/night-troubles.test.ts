import { describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import type { HandOverCause } from '../../../src/domain/model/hand-over-cause.ts';
import { nightTroubles } from '../../../src/domain/policies/night-troubles.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';
import { anIssue, drive, NOW, taskIn } from '../../support/domain.ts';

const at = (minute: number): string => new Date(NOW.getTime() + minute * 60_000).toISOString();

function event(
  minute: number,
  name: string,
  data: Record<string, unknown> = {},
  taskKey?: string,
): RunEvent {
  return { ts: at(minute), level: 'info', event: name, data, taskKey };
}

const NONE = nightTroubles([], []);

describe('nightTroubles', () => {
  it('finds none in a night that went well', () => {
    const events = [
      event(0, 'shift.started'),
      event(0, 'scout.started'),
      event(1, 'scout.selected'),
      event(9, 'shift.stopped', { by: 'ctrl_c' }),
    ];

    expect(nightTroubles([taskIn('READY'), taskIn('MERGED'), taskIn('QUEUED')], events)).toEqual({
      lostRounds: [],
      outages: [],
      rateLimits: [],
      failedAttempts: [],
      restarts: [],
      unfinished: [],
      isBreakerOpen: false,
    });
  });

  it.each<[string, Record<string, unknown> | undefined, string]>([
    [
      'a failed network',
      { code: 'HTTP_NETWORK', error: { context: { reason: 'ENOTFOUND' } } },
      'the network failed (ENOTFOUND)',
    ],
    ['a request without an answer', { code: 'HTTP_TIMEOUT' }, 'a request timed out'],
    ['a server error', { code: 'HTTP_503' }, 'a server failed (HTTP_503)'],
    ['any other failure', { code: 'RATE_LIMIT_OUTLASTS_SHIFT' }, 'RATE_LIMIT_OUTLASTS_SHIFT'],
    ['a failure without a code', { error: 'odd' }, 'it was cut short'],
    ['no word about it', undefined, 'it was cut short'],
  ])('says why a Scout round was lost: %s', (_what, data, why) => {
    const events = [
      event(5, 'scout.started'),
      ...(data === undefined ? [] : [event(6, 'scout.failed', data)]),
      event(35, 'scout.started'),
      event(36, 'scout.selected'),
    ];

    expect(nightTroubles([], events)).toEqual({ ...NONE, lostRounds: [{ at: at(5), why }] });
  });

  it('gives each outage its services and its end, the last sign of life when it never ended', () => {
    const events = [
      event(2, 'shift.waiting', { down: ['internet', 'github'] }),
      event(7, 'shift.continued'),
      event(10, 'shift.waiting', { down: 'odd' }),
      event(12, 'spend.recorded'),
      event(99, 'report.published'),
    ];

    expect(nightTroubles([], events).outages).toEqual([
      { from: at(2), to: at(7), services: ['internet', 'github'] },
      { from: at(10), to: at(12), services: [] },
    ]);
  });

  it('adds up the waits for a rate limit by service', () => {
    const events = [
      event(1, 'rate_limit.waiting', { service: 'sonar', waitMs: 60_000 }),
      event(3, 'rate_limit.waiting', { service: 'github', waitMs: 30_000 }),
      event(5, 'rate_limit.waiting', { service: 'sonar', waitMs: 120_000 }),
      event(20, 'task.left'),
    ];

    expect(nightTroubles([], events).rateLimits).toEqual([
      { service: 'sonar', waits: 2, waitedMs: 180_000 },
      { service: 'github', waits: 1, waitedMs: 30_000 },
    ]);
  });

  it('lists every failed or refused attempt, also one before a fix that held', () => {
    const retried = drive(taskIn('RETRYABLE'), [
      ...(['retry', 'start_fix', 'fix_committed', 'pr_opened', 'gate_passed'] as const),
    ]);
    const tooBig = drive(taskIn('FIXING'), ['limits_exceeded']);

    expect(nightTroubles([retried, tooBig], []).failedAttempts).toEqual([
      { key: 'AX-1', name: 'App' },
      { key: 'AX-1', name: 'App' },
    ]);
  });

  it('knows the restarts and an open circuit breaker', () => {
    const events = [event(3, 'shift.resumed'), event(8, 'shift.circuit_opened')];

    expect(nightTroubles([], events)).toEqual({
      ...NONE,
      restarts: [at(3)],
      isBreakerOpen: true,
    });
  });

  describe('counts an issue as unfinished', () => {
    const handedOver = (cause: HandOverCause): FixTask =>
      taskIn('QUEUED').transition({ type: 'escalate', reason: 'x', cause }, NOW);

    it.each<[HandOverCause, number]>([
      ['crew', 1],
      ['outage', 1],
      ['fix', 0],
    ])('when it was handed over because of: %s, %i', (cause, count) => {
      expect(nightTroubles([handedOver(cause)], []).unfinished).toHaveLength(count);
    });

    it.each([
      ['FIXED', 1],
      ['READY', 0],
    ] as const)('when it was parked and is now %s: %i', (status, count) => {
      const events = [event(1, 'task.parked', {}, 'AX-1'), event(2, 'task.parked', {}, 'AX-1')];

      expect(nightTroubles([taskIn(status)], events).unfinished).toHaveLength(count);
    });

    it('once, also when both are so', () => {
      const other = FixTask.queue(anIssue({ key: 'AX-2' }), { maxAttempts: 2, now: NOW });
      const events = [event(1, 'task.parked', {}, 'AX-1')];

      expect(nightTroubles([handedOver('crew'), other], events).unfinished).toEqual([
        { key: 'AX-1', name: 'App' },
      ]);
    });
  });
});
