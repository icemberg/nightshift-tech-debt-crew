import { describe, expect, it } from 'vitest';

import { ShutDown } from '../../../src/bootstrap/shut-down.ts';

function aShutDown() {
  const steps: string[] = [];
  const step = (name: string) => (): Promise<void> => {
    steps.push(name);
    return Promise.resolve();
  };
  const shutDown = new ShutDown(
    (signal) => step(`stop all ${signal}`)(),
    (code) => {
      steps.push(`exit ${String(code)}`);
    },
  );
  const work = { stopped: (by: string) => step(`log ${by}`)(), release: step('release') };
  return { shutDown, steps, work };
}

describe('ShutDown', () => {
  it.each([
    ['ctrl_c', 130],
    ['stop_command', 0],
  ] as const)('takes the same path for %s, and says who asked', async (by, code) => {
    const { shutDown, steps, work } = aShutDown();
    shutDown.during(work);

    await shutDown.stop(by);

    expect(steps).toEqual([`log ${by}`, 'stop all SIGINT', 'release', `exit ${String(code)}`]);
  });

  it('lets the work note what has ended before it releases the lock', async () => {
    const steps: string[] = [];
    let ended = Promise.resolve();
    const stopAll = (): Promise<void> => {
      for (let hop = 0; hop < 20; hop += 1) {
        ended = ended.then(() => undefined);
      }
      ended = ended.then(() => {
        steps.push('forget the run');
      });
      return Promise.resolve();
    };
    const shutDown = new ShutDown(stopAll, () => undefined);
    const release = (): Promise<void> => {
      steps.push('release');
      return Promise.resolve();
    };
    shutDown.during({ stopped: () => Promise.resolve(), release });

    await shutDown.stop('ctrl_c');

    expect(steps).toEqual(['forget the run', 'release']);
  });

  it('logs nothing and keeps the lock when the system ends the crew: that is a crash', async () => {
    const { shutDown, steps, work } = aShutDown();
    shutDown.during(work);

    await shutDown.terminate();

    expect(steps).toEqual(['stop all SIGTERM', 'exit 143']);
  });

  it('stops once, however often it is asked', async () => {
    const { shutDown, steps } = aShutDown();

    await Promise.all([shutDown.stop('ctrl_c'), shutDown.stop('ctrl_c'), shutDown.terminate()]);

    expect(steps).toEqual(['stop all SIGINT', 'exit 130']);
  });

  it('forgets work that has ended', async () => {
    const { shutDown, steps, work } = aShutDown();
    shutDown.during(work)();

    await shutDown.stop('ctrl_c');

    expect(steps).toEqual(['stop all SIGINT', 'exit 130']);
  });

  it('still stops when the log or the lock cannot be written', async () => {
    const { shutDown, steps } = aShutDown();
    const broken = () => Promise.reject(new Error('disk full'));
    shutDown.during({ stopped: broken, release: broken });

    await shutDown.stop('ctrl_c');

    expect(steps).toEqual(['stop all SIGINT', 'exit 130']);
  });
});
