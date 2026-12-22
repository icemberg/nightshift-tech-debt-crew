import { describe, expect, it } from 'vitest';

import { advance, loadTask, record, untrusted } from '../../../src/application/task-flow.ts';
import { TaskNotFoundError } from '../../../src/domain/errors.ts';
import { FixTask } from '../../../src/domain/model/fix-task.ts';
import { TRUNCATION_MARKER } from '../../../src/domain/policies/untrusted-text.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { NOW, drive, taskIn } from '../../support/domain.ts';
import { FixedClock } from '../../support/fakes/fixed-clock.ts';
import { InMemoryHandedOverIssues } from '../../support/fakes/in-memory-handed-over-issues.ts';
import { InMemoryRunLog } from '../../support/fakes/in-memory-run-log.ts';
import { InMemoryTaskLedger } from '../../support/fakes/in-memory-task-ledger.ts';

function store() {
  return {
    ledger: new InMemoryTaskLedger(),
    runLog: new InMemoryRunLog(new FixedClock()),
    handedOver: new InMemoryHandedOverIssues(),
  };
}

describe('loadTask', () => {
  it('restores the stored task', async () => {
    const { ledger } = store();
    await ledger.save(taskIn('FIXING'));

    const task = await loadTask(ledger, 'AX-1');

    expect(task).toBeInstanceOf(FixTask);
    expect(task.status).toBe('FIXING');
  });

  it('throws TaskNotFoundError for an unknown key', async () => {
    expect(await rejectionOf(loadTask(store().ledger, 'AX-404'))).toBeInstanceOf(TaskNotFoundError);
  });
});

describe('advance', () => {
  it('leaves a RETRYABLE task with attempts to spare as RETRYABLE', () => {
    const task = advance(taskIn('FIXING', 2), { type: 'fix_failed', feedback: 'NPE' }, NOW);

    expect(task.status).toBe('RETRYABLE');
  });

  it('escalates a task that failed its last attempt, keeping the feedback', () => {
    const lastTry = drive(taskIn('RETRYABLE', 2), ['retry', 'start_fix']);

    const task = advance(lastTry, { type: 'fix_failed', feedback: 'NPE in AppTest' }, NOW);

    expect(task.status).toBe('NEEDS_HUMAN');
    expect(task.lastFeedback).toBe('Attempts exhausted (2 of 2). Last feedback: NPE in AppTest');
  });

  it('applies any other event as it is', () => {
    expect(advance(taskIn('QUEUED'), { type: 'start_fix' }, NOW).status).toBe('FIXING');
  });
});

describe('record', () => {
  it('saves the task, then logs the event with its status', async () => {
    const { ledger, runLog, handedOver } = store();

    await record({ ledger, runLog, handedOver }, taskIn('FIXING'), {
      event: 'fix.started',
      data: { n: 1 },
    });

    expect((await ledger.get('AX-1'))?.status).toBe('FIXING');
    expect(await runLog.readAll()).toEqual([
      expect.objectContaining({
        event: 'fix.started',
        level: 'info',
        taskKey: 'AX-1',
        data: { status: 'FIXING', n: 1 },
      }),
    ]);
  });

  it('adds task.ready for a READY task, with the pull request', async () => {
    const { ledger, runLog, handedOver } = store();

    await record({ ledger, runLog, handedOver }, taskIn('READY'), { event: 'verify.gate' });

    expect(runLog.names()).toEqual(['verify.gate', 'task.ready']);
  });

  it('adds task.needs_human for a NEEDS_HUMAN task, with the reason', async () => {
    const { ledger, runLog, handedOver } = store();
    const task = taskIn('FIXING').transition({ type: 'escalate', reason: 'gaming' }, NOW);

    await record({ ledger, runLog, handedOver }, task, { event: 'fix.rejected', level: 'warn' });

    const events = await runLog.readAll();
    expect(events.map((event) => [event.event, event.level])).toEqual([
      ['fix.rejected', 'warn'],
      ['task.needs_human', 'warn'],
    ]);
    expect(events.at(-1)?.data).toEqual({ reason: 'gaming', pullRequestUrl: undefined });
  });
});

describe('record, for the nights to come', () => {
  it.each([
    ['fix', ['AX-1']],
    ['crew', []],
    ['outage', []],
  ] as const)('remembers a hand-over for the cause %s: %j', async (cause, keys) => {
    const target = store();
    const event = { type: 'escalate', reason: 'x', cause } as const;

    await record(target, taskIn('FIXING').transition(event, NOW), { event: 'task.escalated' });

    expect([...(await target.handedOver.all()).keys()]).toEqual(keys);
  });
});

describe('untrusted', () => {
  it('cuts text to the budget with the visible marker', () => {
    const text = untrusted('x'.repeat(500), 100);

    expect(text).toHaveLength(100);
    expect(text.endsWith(TRUNCATION_MARKER)).toBe(true);
  });
});
