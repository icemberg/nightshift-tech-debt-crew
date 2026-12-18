import type { HttpRequest } from '../http/http-client.ts';

export const SONAR_CLOUD_URL = 'https://sonarcloud.io';

/** How to reach one SonarQube Cloud project. */
export interface SonarConnection {
  /** SONAR_CLOUD_URL, or a stub server in tests. */
  readonly baseUrl: string;
  readonly token: string;
  readonly organization: string;
  readonly projectKey: string;
}

/** A signed-in GET of a Web API path. `name` is what errors call it. */
export function sonarRequest(
  connection: SonarConnection,
  name: string,
  path: string,
  params: Readonly<Record<string, string>>,
): HttpRequest {
  const url = new URL(path, connection.baseUrl);
  url.search = new URLSearchParams(params).toString();
  return { name, url: url.href, headers: { authorization: `Bearer ${connection.token}` } };
}
