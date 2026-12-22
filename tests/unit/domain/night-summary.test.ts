import { describe, expect, it } from 'vitest';

import { handOverGroups, summarizeNight } from '../../../src/domain/model/night-summary.ts';
import { NOW, taskIn } from '../../support/domain.ts';

const SPEND = { estimatedUsd: 3.25, coveredUsd: 3, billableUsd: 0.25 };
const EXTRAS = { recoveredCrashes: 1, spend: SPEND };

describe('summarizeNight', () => {
  it('counts every status, zeros included', () => {
    const summary = summarizeNight([taskIn('READY'), taskIn('READY'), taskIn('SKIPPED')], EXTRAS);

    expect(summary.countsByStatus).toEqual({
      QUEUED: 0,
      FIXING: 0,
      FIXED: 0,
      AWAITING_GATE: 0,
      READY: 2,
      MERGED: 0,
      RETRYABLE: 0,
      NEEDS_HUMAN: 0,
      SKIPPED: 1,
    });
    expect(summary.totalTasks).toBe(3);
  });

  it('lists the tasks that need a human, with their reason', () => {
    const escalated = taskIn('READY').transition({ type: 'escalate', reason: 'conflict' }, NOW);

    expect(summarizeNight([escalated, taskIn('READY')], EXTRAS).needsHuman).toEqual([
      {
        key: 'AX-1',
        rule: 'java:S1118',
        message: 'Add a private constructor to hide the implicit public one.',
        component: 'src/main/java/App.java',
        line: 10,
        reason: 'conflict',
        pullRequestUrl: 'https://github.com/icemberg/sample-java/pull/1',
      },
    ]);
  });

  it('lists what is ready with the title and the address of its pull request', () => {
    expect(summarizeNight([taskIn('READY'), taskIn('QUEUED')], EXTRAS).ready).toEqual([
      {
        key: 'AX-1',
        title: 'fix(App): add a private constructor to hide the implicit public one [java:S1118]',
        pullRequestUrl: 'https://github.com/icemberg/sample-java/pull/1',
      },
    ]);
  });

  it('groups what needs a human by rule and message, the largest group first', () => {
    const entry = (key: string, rule: string, message: string) => ({
      ...{ key, rule, message },
      component: 'src/A.java',
    });

    const groups = handOverGroups([
      entry('AX-1', 'java:S1', 'one'),
      entry('AX-2', 'java:S2', 'zone'),
      entry('AX-3', 'java:S2', 'other'),
      entry('AX-4', 'java:S2', 'zone'),
    ]);

    expect(
      groups.map(({ rule, message, entries }) => [rule, message, entries.map(({ key }) => key)]),
    ).toEqual([
      ['java:S2', 'zone', ['AX-2', 'AX-4']],
      ['java:S1', 'one', ['AX-1']],
      ['java:S2', 'other', ['AX-3']],
    ]);
  });

  it('carries the recovered crashes and spend', () => {
    const summary = summarizeNight([], EXTRAS);

    expect(summary.recoveredCrashes).toBe(1);
    expect(summary.spend).toEqual(SPEND);
    expect(summary.totalTasks).toBe(0);
  });

  it('is frozen', () => {
    const summary = summarizeNight([taskIn('NEEDS_HUMAN')], EXTRAS);

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.countsByStatus)).toBe(true);
    expect(Object.isFrozen(summary.needsHuman)).toBe(true);
  });
});
