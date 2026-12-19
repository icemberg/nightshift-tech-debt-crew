import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { GateAnalysis } from '../../../src/domain/policies/gate-result.ts';
import { StubSonarServer, type SonarApiIssue } from '../../support/stub-sonar-server.ts';

const TOKEN = 'test-sonar-token';
const PROJECT = 'icemberg_sample-java';
const OLD = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const NEW = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3';
const CONDITION = { metric: 'new_coverage', actual: '61.5', threshold: '80' };

function issue(index: number, project = PROJECT): SonarApiIssue {
  return {
    key: `AX-${String(index)}`,
    rule: 'java:S1118',
    severity: 'MINOR',
    component: `${project}:src/main/java/App${String(index)}.java`,
    line: 1,
    message: 'Add a private constructor.',
    effort: '5min',
    type: 'CODE_SMELL',
    status: 'OPEN',
  };
}

const ANALYSES: readonly GateAnalysis[] = [
  { sha: OLD, status: 'PASSED', failedConditions: [] },
  { sha: NEW, status: 'FAILED', failedConditions: [CONDITION] },
];

describe('StubSonarServer', () => {
  let server: StubSonarServer;

  beforeEach(async () => {
    server = await StubSonarServer.start({
      token: TOKEN,
      projectKey: PROJECT,
      issues: [1, 2, 3, 4, 5].map((index) => issue(index)).concat(issue(6, 'other')),
      analyses: { '7': ANALYSES },
    });
  });

  afterEach(async () => {
    await server.close();
  });

  /** Sends the token unless it is null. */
  async function get(path: string, token: string | null = TOKEN): Promise<Response> {
    const headers: Record<string, string> =
      token === null ? {} : { authorization: `Bearer ${token}` };
    return fetch(`${server.url}${path}`, { headers, signal: AbortSignal.timeout(5_000) });
  }

  async function getJson(path: string): Promise<unknown> {
    return (await get(path)).json();
  }

  function gate(pr: number): Promise<unknown> {
    return getJson(
      `/api/qualitygates/project_status?projectKey=${PROJECT}&pullRequest=${String(pr)}`,
    );
  }

  function pullRequests(): Promise<unknown> {
    return getJson(`/api/project_pull_requests/list?project=${PROJECT}`);
  }

  function listed(sha: string, qualityGateStatus: string, key = '7'): unknown {
    return { pullRequests: [{ key, status: { qualityGateStatus }, commit: { sha } }] };
  }

  it('pages the issues of the project', async () => {
    const first = await getJson(`/api/issues/search?projects=${PROJECT}&ps=2&p=1`);
    const last = await getJson(`/api/issues/search?projects=${PROJECT}&ps=2&p=3`);

    expect(first).toMatchObject({ total: 5, paging: { pageIndex: 1, pageSize: 2, total: 5 } });
    expect((first as { issues: unknown[] }).issues).toHaveLength(2);
    expect((last as { issues: SonarApiIssue[] }).issues.map((entry) => entry.key)).toEqual([
      'AX-5',
    ]);
  });

  it('serves only the issues of the asked project', async () => {
    expect(await getJson('/api/issues/search?projects=other')).toMatchObject({ total: 1 });
  });

  it('serves only issues in the asked statuses, and can be given other issues', async () => {
    const closed = { ...issue(8), status: 'CLOSED' };
    server.setIssues([issue(7), closed]);

    const open = await getJson(
      `/api/issues/search?projects=${PROJECT}&issueStatuses=OPEN,CONFIRMED`,
    );

    expect((open as { issues: unknown[] }).issues).toEqual([issue(7)]);
    expect(await getJson(`/api/issues/search?projects=${PROJECT}`)).toMatchObject({ total: 2 });
  });

  it('answers 401 without the token, and never records the token', async () => {
    expect((await get(`/api/issues/search?projects=${PROJECT}`, null)).status).toBe(401);
    expect((await get(`/api/issues/search?projects=${PROJECT}`, 'wrong')).status).toBe(401);
    await get(`/api/issues/search?projects=${PROJECT}`);

    expect(server.requests().map((request) => request.authorized)).toEqual([false, false, true]);
    expect(JSON.stringify(server.requests())).not.toContain(TOKEN);
  });

  it('lists the analyses of a pull request in order, then repeats the last', async () => {
    expect(await pullRequests()).toEqual(listed(OLD, 'OK'));
    expect(server.currentAnalysis(7)?.sha).toBe(OLD);
    expect(await pullRequests()).toEqual(listed(NEW, 'ERROR'));
    expect(await pullRequests()).toEqual(listed(NEW, 'ERROR'));
    expect(server.currentAnalysis(7)?.sha).toBe(NEW);
  });

  it('reports the gate of the analysis it listed last, without moving on', async () => {
    await pullRequests();
    expect(await gate(7)).toEqual({ projectStatus: { status: 'OK', conditions: [] } });
    expect(await gate(7)).toEqual({ projectStatus: { status: 'OK', conditions: [] } });
    await pullRequests();

    const failed = {
      projectStatus: {
        status: 'ERROR',
        conditions: [
          {
            status: 'ERROR',
            metricKey: 'new_coverage',
            comparator: 'LT',
            errorThreshold: '80',
            actualValue: '61.5',
          },
        ],
      },
    };
    expect(await gate(7)).toEqual(failed);
  });

  it('reports no gate for a pull request with no analysis, until one is added', async () => {
    expect(await gate(8)).toEqual({ projectStatus: { status: 'NONE', conditions: [] } });
    expect(server.currentAnalysis(8)).toBeUndefined();

    server.analyse(8, { sha: NEW, status: 'PASSED', failedConditions: [] });
    await pullRequests();

    expect(await gate(8)).toMatchObject({ projectStatus: { status: 'OK' } });
    expect(server.currentAnalysis(8)?.sha).toBe(NEW);
  });

  it('fails the next calls with a scripted status, then recovers', async () => {
    server.failNext(503, 2);

    expect((await get(`/api/issues/search?projects=${PROJECT}`)).status).toBe(503);
    expect((await get(`/api/issues/search?projects=${PROJECT}`)).status).toBe(503);
    expect((await get(`/api/issues/search?projects=${PROJECT}`)).status).toBe(200);
  });

  it('shows its own project and answers 404 for any other', async () => {
    expect(await getJson(`/api/components/show?component=${PROJECT}`)).toMatchObject({
      component: { key: PROJECT },
    });
    expect((await get('/api/components/show?component=other')).status).toBe(404);
  });

  it('answers 404 for an unknown route and 400 without a project', async () => {
    expect((await get('/api/rules/search')).status).toBe(404);
    expect((await get('/api/issues/search')).status).toBe(400);
    expect((await get('/api/project_pull_requests/list?project=other')).status).toBe(404);
  });
});
