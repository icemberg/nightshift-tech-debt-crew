import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PermanentError, TransientError } from '../../../src/domain/errors.ts';
import { SonarCloudIssueSource } from '../../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  SONAR_PROJECT,
  anApiIssue,
  connectionTo,
  directHttp,
  startStubSonar,
} from '../../support/sonar.ts';
import type { StubSonarServer } from '../../support/stub-sonar-server.ts';

describe('SonarCloudIssueSource', { timeout: 20_000 }, () => {
  let server: StubSonarServer;

  beforeEach(async () => {
    server = await startStubSonar();
  });

  afterEach(async () => {
    await server.close();
  });

  function source(token?: string): SonarCloudIssueSource {
    const rules = ['java:S1118', 'java:S1481'];
    return new SonarCloudIssueSource(directHttp(), connectionTo(server, token), rules);
  }

  function seed(count: number): void {
    server.setIssues(
      Array.from({ length: count }, (_, n) => anApiIssue({ key: `AX-${String(n)}` })),
    );
  }

  it('asks for the open issues of the allowed rules in the project, signed in', async () => {
    await source().listOpenIssues();

    expect(server.requests()).toEqual([
      {
        method: 'GET',
        path: '/api/issues/search',
        query: {
          componentKeys: SONAR_PROJECT,
          organization: 'icemberg',
          issueStatuses: 'OPEN,CONFIRMED',
          rules: 'java:S1118,java:S1481',
          ps: '500',
          p: '1',
        },
        authorized: true,
      },
    ]);
  });

  it('leaves out closed issues and issues without a file', async () => {
    server.setIssues([
      anApiIssue({ key: 'AX-1' }),
      anApiIssue({ key: 'AX-2', status: 'CLOSED' }),
      anApiIssue({ key: 'AX-3', component: SONAR_PROJECT }),
      anApiIssue({ key: 'AX-4', status: 'CONFIRMED' }),
    ]);

    expect((await source().listOpenIssues()).map((issue) => issue.key)).toEqual(['AX-1', 'AX-4']);
  });

  it.each([
    [500, 1],
    [501, 2],
    [1_200, 3],
  ])('reads all %i issues in %i pages', async (count, pages) => {
    seed(count);

    const issues = await source().listOpenIssues();

    expect(new Set(issues.map((issue) => issue.key)).size).toBe(count);
    expect(server.requests()).toHaveLength(pages);
  });

  it('stops at the 10,000 issues SonarQube will page through', async () => {
    seed(10_001);

    expect(await source().listOpenIssues()).toHaveLength(10_000);
    expect(server.requests()).toHaveLength(20);
  });

  it('reports an outage as transient after one try, for the shift to wait it out', async () => {
    server.failNext(503, 10);

    expect(await rejectionOf(source().listOpenIssues())).toBeInstanceOf(TransientError);
    expect(server.requests()).toHaveLength(1);
  });

  it('reports a rejected token at once', async () => {
    const error = await rejectionOf(source('wrong').listOpenIssues());

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code: 'HTTP_AUTH' });
    expect(server.requests()).toHaveLength(1);
  });

  it('refuses a response that does not match the schema', async () => {
    server.setIssues([anApiIssue({ type: 'SOMETHING_NEW' })]);

    const error = await rejectionOf(source().listOpenIssues());

    expect(error).toBeInstanceOf(PermanentError);
    expect(error).toMatchObject({ code: 'INVALID_RESPONSE' });
    expect((error as Error).message).toContain('issues.0.type');
  });
});
