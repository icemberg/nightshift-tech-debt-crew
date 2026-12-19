import type { SonarIssue } from '../../src/domain/model/sonar-issue.ts';
import { FetchHttpClient } from '../../src/infrastructure/http/fetch-http-client.ts';
import type { HttpClient } from '../../src/infrastructure/http/http-client.ts';
import { RetryingHttpClient } from '../../src/infrastructure/http/retrying-http-client.ts';
import type { SonarConnection } from '../../src/infrastructure/sonar/sonar-connection.ts';
import { FixedClock } from './fakes/fixed-clock.ts';
import { StubSonarServer, type SonarApiIssue } from './stub-sonar-server.ts';

// What the tests of both SonarQube Cloud adapters share.

export const SONAR_PROJECT = 'icemberg_sample-java';
const STUB_TOKEN = 'test-sonar-token';

export function startStubSonar(token = STUB_TOKEN): Promise<StubSonarServer> {
  return StubSonarServer.start({ token, projectKey: SONAR_PROJECT });
}

export function connectionTo(server: StubSonarServer, token = STUB_TOKEN): SonarConnection {
  return {
    baseUrl: server.url,
    token,
    organization: 'icemberg',
    projectKey: SONAR_PROJECT,
  };
}

/** The HTTP client production uses, with retries that wait on a fixed clock. */
export function retryingHttp(): HttpClient {
  return new RetryingHttpClient(new FetchHttpClient(), {
    clock: new FixedClock(),
    random: () => 0.5,
  });
}

/** An issue as SonarQube returns it, on App.java of the stub's project. */
export function anApiIssue(overrides: Partial<SonarApiIssue> = {}): SonarApiIssue {
  return {
    key: 'AX-1',
    rule: 'java:S1118',
    severity: 'MAJOR',
    component: `${SONAR_PROJECT}:src/main/java/App.java`,
    line: 10,
    message: 'Add a private constructor to hide the implicit public one.',
    effort: '5min',
    type: 'CODE_SMELL',
    status: 'OPEN',
    ...overrides,
  };
}

/** The API's form of a domain issue, so a contract test can seed the stub with one. */
export function toApiIssue(issue: SonarIssue): SonarApiIssue {
  const { effortMinutes, component, hasSecurityImpact, ...same } = issue;
  // The lowest severity, so the impact does not raise the severity of the issue.
  const impacts = hasSecurityImpact ? [{ softwareQuality: 'SECURITY', severity: 'INFO' }] : [];
  return {
    ...same,
    impacts,
    component: `${SONAR_PROJECT}:${component}`,
    effort: `${String(effortMinutes)}min`,
    status: 'OPEN',
  };
}
