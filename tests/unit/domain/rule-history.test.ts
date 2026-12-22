import { describe, expect, it } from 'vitest';

import { FixTask, type FixTaskState } from '../../../src/domain/model/fix-task.ts';
import { ruleHistory } from '../../../src/domain/policies/rule-history.ts';
import { A_DESCRIPTION, anIssue, drive, NOW } from '../../support/domain.ts';
import { nightTasks } from '../../support/night-fixture.ts';

function queued(key: string, overrides: Parameters<typeof anIssue>[0] = {}): FixTask {
  return FixTask.queue(anIssue({ key, ...overrides }), { maxAttempts: 2, now: NOW });
}

function entriesOf(history: string | undefined): readonly unknown[] {
  const [, ...lines] = (history ?? '').split('\n');
  return lines.map((line) => JSON.parse(line) as unknown);
}

describe('ruleHistory', () => {
  const mine = queued('AX-9');

  it('says nothing about the first issue of a rule', () => {
    const others: FixTaskState[] = [
      mine,
      queued('AX-1'),
      drive(queued('AX-2', { rule: 'java:S2' }), ['start_fix', 'fix_committed']),
    ];

    expect(ruleHistory(others, mine.issue)).toBeUndefined();
  });

  it('gives the place, the outcome and the change or the reason of each earlier one', () => {
    const ready = drive(queued('AX-1'), [
      ...(['start_fix', 'fix_committed', 'fix_described'] as const),
      ...(['pr_opened', 'gate_passed'] as const),
    ]);
    const stuck = queued('AX-2', { component: 'src/B.java', line: undefined }).transition(
      { type: 'escalate', reason: 'Needs a design.' },
      new Date(NOW.getTime() + 1_000),
    );

    const history = ruleHistory([ready, stuck, mine], mine.issue);

    expect(history?.split('\n')[0]).toBe('Tonight: 1 READY, 1 NEEDS_HUMAN. The latest first:');
    expect(entriesOf(history)).toEqual([
      { file: 'src/B.java', outcome: 'NEEDS_HUMAN', reason: 'Needs a design.' },
      {
        file: 'src/main/java/App.java',
        line: 10,
        outcome: 'READY',
        change: A_DESCRIPTION.change,
      },
    ]);
  });

  it('does not show the feedback of an earlier attempt as the reason of a success', () => {
    const ready = drive(queued('AX-1'), [
      ...(['start_fix', 'fix_failed', 'retry', 'start_fix', 'fix_committed'] as const),
      ...(['pr_opened', 'gate_passed'] as const),
    ]);

    expect(ruleHistory([ready], mine.issue)).not.toContain('feedback');
  });

  it('counts all, but lists only the latest eight, each with a short text', () => {
    const many = Array.from({ length: 12 }, (_, n) =>
      queued(`AX-1${String(n)}`, { line: n + 1 }).transition(
        { type: 'escalate', reason: 'x'.repeat(900) },
        new Date(NOW.getTime() + n * 1_000),
      ),
    );

    const history = ruleHistory(many, mine.issue) ?? '';

    expect(history).toMatch(/^Tonight: 12 NEEDS_HUMAN\./);
    expect(entriesOf(history)).toMatchObject([12, 11, 10, 9, 8, 7, 6, 5].map((line) => ({ line })));
    expect(history.length).toBeLessThan(3_500);
    expect(history).toContain('[truncated]');
  });

  it('would have shown the contradicting answers of the first night', () => {
    const tasks = nightTasks();
    const last = tasks.findLast(({ issue }) => issue.rule === 'java:S9363');
    const others = tasks.filter(({ key }) => key !== last?.key);

    const history = ruleHistory(others, last?.issue ?? anIssue()) ?? '';

    expect(history).toMatch(/^Tonight: 13 READY, 4 NEEDS_HUMAN\./);
    expect(history).toContain('Europe/Frankfurt');
    expect(entriesOf(history)).toHaveLength(8);
  });
});
