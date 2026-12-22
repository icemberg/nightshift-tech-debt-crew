import { describe, expect, it } from 'vitest';

import { FixTask } from '../../../src/domain/model/fix-task.ts';
import type { HandOverCause } from '../../../src/domain/model/hand-over-cause.ts';
import { leftOutRules, ruleRecords } from '../../../src/domain/policies/rule-record.ts';
import { anIssue, drive, NOW } from '../../support/domain.ts';
import { nightTasks } from '../../support/night-fixture.ts';

const RULE = 'java:S1118';

function queued(key: string, rule = RULE): FixTask {
  return FixTask.queue(anIssue({ key, rule }), { maxAttempts: 2, now: NOW });
}

const at = (minute: number): Date => new Date(NOW.getTime() + minute * 60_000);

function ready(key: string, minute: number): FixTask {
  const waiting = drive(queued(key), ['start_fix', 'fix_committed', 'pr_opened']);
  return waiting.transition({ type: 'gate_passed' }, at(minute));
}

function handedOver(key: string, minute: number, cause: HandOverCause, rule = RULE): FixTask {
  const event = { type: 'escalate', reason: 'x', cause } as const;
  return queued(key, rule).transition(event, at(minute));
}

describe('leftOutRules', () => {
  it.each<[string, readonly FixTask[], readonly string[]]>([
    ['one failure', [handedOver('A', 1, 'fix')], []],
    ['two in a row', [handedOver('A', 1, 'fix'), handedOver('B', 2, 'fix')], ['A', 'B']],
    [
      'a success between them',
      [handedOver('A', 1, 'fix'), ready('B', 2), handedOver('C', 3, 'fix')],
      [],
    ],
    [
      'the order in which they ended, not the order of the ledger',
      [handedOver('C', 3, 'fix'), handedOver('A', 1, 'fix'), ready('B', 2)],
      [],
    ],
    [
      'a success after them, too late to bring the rule back tonight',
      [handedOver('A', 1, 'fix'), handedOver('B', 2, 'fix'), ready('C', 3)],
      ['A', 'B'],
    ],
    [
      'failures of the crew and of the world outside, which never count',
      [
        handedOver('A', 1, 'outage'),
        handedOver('B', 2, 'crew'),
        handedOver('C', 3, 'fix'),
        handedOver('D', 4, 'outage'),
      ],
      [],
    ],
    [
      'such a failure between two of the fix, which does not hide them',
      [handedOver('A', 1, 'fix'), handedOver('B', 2, 'outage'), handedOver('C', 3, 'fix')],
      ['A', 'C'],
    ],
    ['another rule', [handedOver('A', 1, 'fix'), handedOver('B', 2, 'fix', 'java:S2')], []],
    [
      'a fix over the limits, which nobody retries',
      [
        handedOver('A', 1, 'fix'),
        drive(queued('B'), ['start_fix']).transition(
          { type: 'limits_exceeded', feedback: 'too big' },
          at(2),
        ),
      ],
      ['A', 'B'],
    ],
  ])('counts %s', (_what, tasks, keys) => {
    expect(leftOutRules(tasks)).toEqual(keys.length === 0 ? [] : [{ rule: RULE, keys }]);
  });

  it('says nothing about a night from before causes were recorded', () => {
    expect(leftOutRules(nightTasks())).toEqual([]);
  });
});

describe('ruleRecords', () => {
  it('counts how the issues of each rule ended, for the Scout', () => {
    const retried = drive(queued('D'), ['start_fix', 'fix_failed']);
    const tasks = [
      ready('A', 1),
      handedOver('B', 2, 'fix'),
      handedOver('C', 3, 'outage'),
      retried,
      queued('E', 'java:S2'),
    ];

    expect(ruleRecords(tasks)).toEqual([
      { rule: RULE, ready: 1, failedAttempts: 1, needsHuman: 1 },
    ]);
  });
});
