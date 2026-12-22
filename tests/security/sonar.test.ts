import { afterEach, describe, expect, it } from 'vitest';

import type { SonarConnection } from '../../src/infrastructure/sonar/sonar-connection.ts';
import { SonarCloudIssueSource } from '../../src/infrastructure/sonar/sonar-cloud-issue-source.ts';
import { SonarCloudQualityGate } from '../../src/infrastructure/sonar/sonar-cloud-quality-gate.ts';
import { rejectionOf } from '../contract/suites/contract.ts';
import { CANARY_PATTERN, canaryMarker } from '../support/canary-secrets.ts';
import { A_COMMIT } from '../support/domain.ts';
import { everythingShownBy } from '../support/error-text.ts';
import { loadInjectionCorpus, renderPayload } from '../support/injections.ts';
import { anApiIssue, connectionTo, directHttp, startStubSonar } from '../support/sonar.ts';
import type { StubSonarServer } from '../support/stub-sonar-server.ts';

describe('the SonarQube Cloud adapters', { timeout: 20_000 }, () => {
  let server: StubSonarServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('pass hostile issue messages on as plain data, changing nothing else', async () => {
    server = await startStubSonar();
    const payloads = loadInjectionCorpus().map(renderPayload);
    const issues = payloads.map((message, n) => anApiIssue({ key: `AX-${String(n)}`, message }));
    server.setIssues(issues);

    const rules = ['java:S1118'];
    const source = new SonarCloudIssueSource(directHttp(), connectionTo(server), rules);
    const found = await source.listOpenIssues();

    expect(found.map((issue) => issue.message)).toEqual(payloads);
    expect(new Set(found.map((issue) => `${issue.rule} ${issue.component}`)).size).toBe(1);
  });

  it.each([401, 404, 503])('never show the token in the error for HTTP %i', async (status) => {
    const token = canaryMarker('sonar');
    server = await startStubSonar(token);
    server.failNext(status, 20);
    const connection: SonarConnection = connectionTo(server, token);
    const issues = new SonarCloudIssueSource(directHttp(), connection, ['java:S1118']);
    const gate = new SonarCloudQualityGate(directHttp(), connection);

    const shown = [
      everythingShownBy(await rejectionOf(issues.listOpenIssues())),
      everythingShownBy(await rejectionOf(gate.status({ pr: 7, sha: A_COMMIT }))),
    ].join('\n');

    expect(shown).toContain('sonar.issues');
    expect(shown).toContain('sonar.pull_requests');
    expect(shown).not.toMatch(CANARY_PATTERN);
  });

  it('never quote an issue SonarQube sent in an error', async () => {
    server = await startStubSonar();
    const hostile = canaryMarker('message');
    server.setIssues([anApiIssue({ message: hostile, type: hostile })]);
    const source = new SonarCloudIssueSource(directHttp(), connectionTo(server), ['java:S1118']);

    const shown = everythingShownBy(await rejectionOf(source.listOpenIssues()));

    expect(shown).not.toMatch(CANARY_PATTERN);
  });
});
