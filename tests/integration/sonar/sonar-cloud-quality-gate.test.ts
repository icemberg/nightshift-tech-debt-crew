import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import type { GateResult } from '../../../src/domain/policies/gate-result.ts';
import type { HttpClient } from '../../../src/infrastructure/http/http-client.ts';
import { SonarCloudQualityGate } from '../../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { A_COMMIT } from '../../support/domain.ts';
import { SONAR_PROJECT, connectionTo, retryingHttp, startStubSonar } from '../../support/sonar.ts';
import type { StubSonarServer } from '../../support/stub-sonar-server.ts';

const OTHER_COMMIT = 'beef'.padEnd(40, '0');
const CONDITION = { metric: 'new_coverage', actual: '61.5', threshold: '80' };
const PENDING = { status: 'PENDING', failedConditions: [] };

describe('SonarCloudQualityGate', { timeout: 20_000 }, () => {
  let server: StubSonarServer;

  beforeEach(async () => {
    server = await startStubSonar();
  });

  afterEach(async () => {
    await server.close();
  });

  function status(token?: string): Promise<GateResult> {
    const gate = new SonarCloudQualityGate(retryingHttp(), connectionTo(server, token));
    return gate.status({ pr: 7, sha: A_COMMIT });
  }

  it('needs one request for a passed gate', async () => {
    server.analyse(7, { sha: A_COMMIT, status: 'PASSED', failedConditions: [] });

    expect((await status()).status).toBe('PASSED');
    expect(server.requests().map(({ path, query }) => [path, query])).toEqual([
      ['/api/project_pull_requests/list', { project: SONAR_PROJECT }],
    ]);
  });

  it('reads the failed conditions of a failed gate', async () => {
    server.analyse(7, { sha: A_COMMIT, status: 'FAILED', failedConditions: [CONDITION] });

    expect(await status()).toEqual({
      status: 'FAILED',
      analyzedSha: A_COMMIT,
      failedConditions: [CONDITION],
    });
    expect(server.requests().at(1)).toMatchObject({
      path: '/api/qualitygates/project_status',
      query: { projectKey: SONAR_PROJECT, pullRequest: '7' },
    });
  });

  it('never asks for the conditions of another commit', async () => {
    server.analyse(7, { sha: OTHER_COMMIT, status: 'FAILED', failedConditions: [CONDITION] });

    expect(await status()).toEqual({ ...PENDING, analyzedSha: OTHER_COMMIT });
    expect(server.requests()).toHaveLength(1);
  });

  it('recovers from a short outage and reports a long one as transient', async () => {
    server.analyse(7, { sha: A_COMMIT, status: 'PASSED', failedConditions: [] });
    server.failNext(503, 2);
    expect((await status()).status).toBe('PASSED');

    server.failNext(503, 10);
    expect(await rejectionOf(status())).toBeInstanceOf(TransientError);
  });

  it('reports a rejected token as permanent, never as PENDING', async () => {
    const error = await rejectionOf(status('wrong'));

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code: 'HTTP_AUTH' });
  });
});

describe('SonarCloudQualityGate with unusual answers', () => {
  /** Answers the pull request list and then project_status with these bodies. */
  function statusFrom(list: unknown, projectStatus?: unknown): Promise<GateResult> {
    const http: HttpClient = {
      get: ({ name }) =>
        Promise.resolve(JSON.stringify(name === 'sonar.pull_requests' ? list : projectStatus)),
    };
    const connection = {
      baseUrl: 'http://sonar.test',
      token: 'test',
      organization: 'icemberg',
      projectKey: SONAR_PROJECT,
    };
    return new SonarCloudQualityGate(http, connection).status({ pr: 7, sha: A_COMMIT });
  }

  const commit = { sha: A_COMMIT };
  const failedList = {
    pullRequests: [{ key: '7', status: { qualityGateStatus: 'ERROR' }, commit }],
  };

  it.each([
    ['no pull requests', []],
    ['only another pull request', [{ key: '77', status: { qualityGateStatus: 'OK' }, commit }]],
    ['no status', [{ key: '7', commit }]],
    ['no gate status', [{ key: '7', status: {}, commit }]],
    ['the gate status NONE', [{ key: '7', status: { qualityGateStatus: 'NONE' }, commit }]],
    ['an unknown gate status', [{ key: '7', status: { qualityGateStatus: 'GREAT' }, commit }]],
    ['no commit', [{ key: '7', status: { qualityGateStatus: 'OK' } }]],
    [
      'a short commit id',
      [{ key: '7', status: { qualityGateStatus: 'OK' }, commit: { sha: 'c0ffee0' } }],
    ],
  ])('is PENDING for a list with %s', async (_label, pullRequests) => {
    expect(await statusFrom({ pullRequests })).toMatchObject(PENDING);
  });

  it('stays FAILED, without conditions, when a newer analysis has passed meanwhile', async () => {
    const condition = { status: 'OK', metricKey: 'new_coverage', actualValue: '90' };
    const passed = { projectStatus: { status: 'OK', conditions: [condition] } };

    expect(await statusFrom(failedList, passed)).toEqual({
      status: 'FAILED',
      analyzedSha: A_COMMIT,
      failedConditions: [],
    });
  });

  it('lists only the conditions that failed', async () => {
    const conditions = [
      { status: 'OK', metricKey: 'new_security_rating', actualValue: '1', errorThreshold: '1' },
      { status: 'ERROR', metricKey: 'new_coverage', actualValue: '61.5', errorThreshold: '80' },
      { status: 'ERROR', metricKey: 'new_violations' },
    ];
    const failed = { projectStatus: { status: 'ERROR', conditions } };

    expect((await statusFrom(failedList, failed)).failedConditions).toEqual([
      CONDITION,
      { metric: 'new_violations' },
    ]);
  });

  it.each([[{}], [{ pullRequests: [{ key: 7 }] }]])('refuses the list %j', async (list) => {
    expect(await rejectionOf(statusFrom(list))).toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});
