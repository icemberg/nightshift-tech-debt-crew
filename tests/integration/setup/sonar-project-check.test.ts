import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sonarProjectCheck } from '../../../src/infrastructure/setup/sonar-project-check.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { everythingShownBy } from '../../support/error-text.ts';
import { SONAR_PROJECT, connectionTo, retryingHttp, startStubSonar } from '../../support/sonar.ts';
import type { StubSonarServer } from '../../support/stub-sonar-server.ts';

describe('sonarProjectCheck', () => {
  let server: StubSonarServer;

  beforeEach(async () => {
    server = await startStubSonar();
  });

  afterEach(async () => {
    await server.close();
  });

  it('finds the project and says when it was last analysed', async () => {
    const check = sonarProjectCheck(retryingHttp(), connectionTo(server));

    expect(await check.run()).toBe(`${SONAR_PROJECT}, last analysed 2026-01-01T20:00:00+0000`);
  });

  it('says so when the project was never analysed, as it then has no issues', async () => {
    const body = JSON.stringify({ component: { key: SONAR_PROJECT } });
    const http = { get: () => Promise.resolve(body) };

    expect(await sonarProjectCheck(http, connectionTo(server)).run()).toBe(
      `${SONAR_PROJECT}, not analysed yet, so it has no issues`,
    );
  });

  it('names SONAR_TOKEN, never its value, when SonarQube rejects it', async () => {
    const token = canaryMarker('sonar');
    const check = sonarProjectCheck(retryingHttp(), connectionTo(server, token));

    const error = await rejectionOf(check.run());

    expect(error).toMatchObject({
      code: 'SONAR_AUTH',
      message: `SONAR_TOKEN is not valid, or may not read ${SONAR_PROJECT}`,
    });
    expect(everythingShownBy(error)).not.toContain(token);
  });

  it('fails for a project SonarQube does not know', async () => {
    const connection = { ...connectionTo(server), projectKey: 'icemberg_missing' };

    expect(await rejectionOf(sonarProjectCheck(retryingHttp(), connection).run())).toMatchObject({
      code: 'SONAR_PROJECT_NOT_FOUND',
      message: 'SonarQube Cloud has no project icemberg_missing that SONAR_TOKEN can see',
    });
  });

  it.each([
    [503, 'HTTP_503'],
    [400, 'HTTP_400'],
  ])('passes HTTP %i on as it is', async (status, code) => {
    server.failNext(status, 10);
    const check = sonarProjectCheck(retryingHttp(), connectionTo(server));

    expect(await rejectionOf(check.run())).toMatchObject({ code });
  });
});
