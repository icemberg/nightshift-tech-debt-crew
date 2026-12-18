import { z } from 'zod';

import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import type { IssueSource } from '../../domain/ports/issue-source.ts';
import { getJson, type HttpClient } from '../http/http-client.ts';
import { apiIssueSchema, toSonarIssue, type ApiIssue } from './issue-translation.ts';
import { sonarRequest, type SonarConnection } from './sonar-connection.ts';

const PAGE_SIZE = 500;

/** SonarQube refuses to page past 10,000 issues. One night needs far fewer. */
const MAX_PAGES = 20;

/** One page of `api/issues/search`. */
export const issuePageSchema = z.object({
  paging: z.object({ total: z.int().nonnegative() }),
  issues: z.array(apiIssueSchema),
});

/** The open issues of one SonarQube Cloud project, on its main branch. */
export class SonarCloudIssueSource implements IssueSource {
  readonly #http: HttpClient;
  readonly #connection: SonarConnection;

  public constructor(http: HttpClient, connection: SonarConnection) {
    this.#http = http;
    this.#connection = connection;
  }

  public async listOpenIssues(): Promise<readonly SonarIssue[]> {
    const issues = await this.#allPages();
    return issues
      .map((issue) => toSonarIssue(issue, this.#connection.projectKey))
      .filter((issue) => issue !== undefined);
  }

  async #allPages(): Promise<readonly ApiIssue[]> {
    const issues: ApiIssue[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const { paging, issues: found } = await this.#page(page);
      issues.push(...found);
      if (found.length === 0 || issues.length >= paging.total) {
        break;
      }
    }
    return issues;
  }

  #page(page: number): Promise<z.infer<typeof issuePageSchema>> {
    const request = sonarRequest(this.#connection, 'sonar.issues', '/api/issues/search', {
      componentKeys: this.#connection.projectKey,
      organization: this.#connection.organization,
      issueStatuses: 'OPEN,CONFIRMED',
      ps: String(PAGE_SIZE),
      p: String(page),
    });
    return getJson(this.#http, request, issuePageSchema);
  }
}
