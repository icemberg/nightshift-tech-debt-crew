import { describe, expect, it } from 'vitest';

import { PermanentError, RateLimitedError, TransientError } from '../../../src/domain/errors.ts';
import {
  ProbedServiceHealth,
  type ServiceProbe,
} from '../../../src/infrastructure/setup/probed-service-health.ts';

const OFFLINE = {
  github: new TransientError('GH_UNAVAILABLE', 'no such host'),
  sonarqube: new TransientError('HTTP_NETWORK', 'ENOTFOUND'),
  aicredits: new TransientError('HTTP_TIMEOUT', 'too slow'),
};

function downWith(errors: Partial<Record<ServiceProbe['service'], Error>>) {
  const services = ['github', 'sonarqube', 'aicredits', 'docker'] as const;
  const probes = services.map((service): ServiceProbe => {
    const error = new Map(Object.entries(errors)).get(service);
    return {
      service,
      ask: () => (error === undefined ? Promise.resolve() : Promise.reject(error)),
    };
  });
  return new ProbedServiceHealth(probes).down();
}

describe('ProbedServiceHealth', () => {
  it('names the internet alone when no remote service answers at all', async () => {
    expect(await downWith(OFFLINE)).toEqual(['internet']);
  });

  it('names a stopped Docker next to the internet', async () => {
    const docker = new PermanentError('DOCKER_NOT_RUNNING', 'stopped');

    expect(await downWith({ ...OFFLINE, docker })).toEqual(['internet', 'docker']);
  });

  it('names the services when one of them still answers, also with an error', async () => {
    const { github, sonarqube } = OFFLINE;

    expect(await downWith({ github, sonarqube })).toEqual(['github', 'sonarqube']);
    expect(
      await downWith({ ...OFFLINE, aicredits: new TransientError('HTTP_502', 'bad gateway') }),
    ).toEqual(['github', 'sonarqube', 'aicredits']);
  });

  it.each<[string, Error]>([
    ['a refused login', new PermanentError('GH_AUTH', 'no')],
    ['a rate limit', new RateLimitedError('github', 60_000)],
    ['a missing program', new PermanentError('BINARY_NOT_FOUND', 'gh')],
    ['a bug of the probe', new TypeError('x')],
  ])('takes %s for no outage', async (_what, github) => {
    expect(await downWith({ github })).toEqual([]);
  });
});
