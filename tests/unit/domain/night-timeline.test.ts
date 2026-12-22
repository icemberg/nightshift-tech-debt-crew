import { describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { nightTimeline } from '../../../src/domain/policies/night-timeline.ts';
import type { RunEvent } from '../../../src/domain/ports/run-log.ts';
import { anIssue, NOW, taskIn } from '../../support/domain.ts';

const at = (minute: number): string => new Date(NOW.getTime() + minute * 60_000).toISOString();

function event(
  minute: number,
  name: string,
  taskKey?: string,
  data: Record<string, unknown> = {},
): RunEvent {
  return { ts: at(minute), level: 'info', event: name, data, taskKey };
}

describe('nightTimeline', () => {
  it('is undefined for a night without a shift', () => {
    expect(nightTimeline([taskIn('READY')], [event(0, 'scout.selected')])).toBeUndefined();
  });

  it('spans each issue from its first step to its last, over a restart in the middle', () => {
    const events = [
      event(0, 'shift.started'),
      event(0, 'scout.started'),
      event(1, 'task.queued', 'AX-1'),
      event(2, 'scout.selected'),
      event(3, 'task.taken', 'AX-1'),
      event(9, 'shift.resumed'),
      event(12, 'task.left', 'AX-1'),
      event(20, 'scout.started'),
      event(30, 'shift.waiting', undefined, { down: ['internet'] }),
      event(40, 'shift.waiting_ended'),
      event(41, 'report.published'),
    ];

    expect(nightTimeline([taskIn('READY')], events)).toEqual({
      from: at(0),
      to: at(40),
      rounds: [
        { at: at(0), isLost: false },
        { at: at(20), isLost: true },
      ],
      issues: [
        {
          key: 'AX-1',
          name: 'App',
          status: 'READY',
          pullRequest: 1,
          from: at(3),
          to: at(12),
        },
      ],
      notStarted: 0,
      outages: [{ from: at(30), to: at(40), services: ['internet'] }],
      restarts: [at(9)],
    });
  });

  it('puts the issues in the order they were worked on, and counts those nobody began', () => {
    const task = (key: string): FixTask =>
      FixTask.queue(anIssue({ key }), { maxAttempts: 2, now: NOW });
    const events = [
      event(0, 'shift.started'),
      event(1, 'task.queued', 'AX-1'),
      event(1, 'task.queued', 'AX-3'),
      event(2, 'task.taken', 'AX-2'),
      event(5, 'task.taken', 'AX-1'),
    ];

    const timeline = nightTimeline([task('AX-1'), task('AX-2'), task('AX-3')], events);

    expect(timeline?.issues.map(({ key }) => key)).toEqual(['AX-2', 'AX-1']);
    expect(timeline?.notStarted).toBe(1);
  });
});
