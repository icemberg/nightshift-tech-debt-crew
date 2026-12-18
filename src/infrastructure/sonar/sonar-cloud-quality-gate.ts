import { z } from 'zod';

import {
  gateResultForCommit,
  type GateAnalysis,
  type GateCondition,
  type GateResult,
} from '../../domain/policies/gate-result.ts';
import type { GateQuery, QualityGate } from '../../domain/ports/quality-gate.ts';
import { getJson, type HttpClient } from '../http/http-client.ts';
import { sonarRequest, type SonarConnection } from './sonar-connection.ts';

const PASSED = 'OK';
const FAILED = 'ERROR';

/** `api/project_pull_requests/list`: the latest analysis of each pull request. */
export const pullRequestListSchema = z.object({
  pullRequests: z.array(
    z.object({
      key: z.string(),
      status: z.object({ qualityGateStatus: z.string().optional() }).optional(),
      commit: z.object({ sha: z.string() }).optional(),
    }),
  ),
});

/** `api/qualitygates/project_status`: the conditions of the gate. */
export const projectStatusSchema = z.object({
  projectStatus: z.object({
    status: z.string(),
    conditions: z
      .array(
        z.object({
          status: z.string(),
          metricKey: z.string(),
          actualValue: z.string().optional(),
          errorThreshold: z.string().optional(),
        }),
      )
      .default([]),
  }),
});

/**
 * The QualityGate of SonarQube Cloud. The verdict and the commit it is for come from one response, the
 * pull request list, so they can never belong to two different analyses. `project_status` does not
 * name its commit, so it only adds the failed conditions to a verdict that already stands.
 */
export class SonarCloudQualityGate implements QualityGate {
  readonly #http: HttpClient;
  readonly #connection: SonarConnection;

  public constructor(http: HttpClient, connection: SonarConnection) {
    this.#http = http;
    this.#connection = connection;
  }

  public async status({ pr, sha }: GateQuery): Promise<GateResult> {
    const latest = await this.#latestAnalysis(pr);
    const result = gateResultForCommit(sha, latest);
    if (result.status !== 'FAILED') {
      return result;
    }
    return Object.freeze({ ...result, failedConditions: await this.#failedConditions(pr) });
  }

  /** Undefined until SonarQube has a verdict for the pull request and says for which commit. */
  async #latestAnalysis(pr: number): Promise<GateAnalysis | undefined> {
    const path = '/api/project_pull_requests/list';
    const request = sonarRequest(this.#connection, 'sonar.pull_requests', path, {
      project: this.#connection.projectKey,
    });
    const { pullRequests } = await getJson(this.#http, request, pullRequestListSchema);
    const found = pullRequests.find((pullRequest) => pullRequest.key === String(pr));
    const verdict = found?.status?.qualityGateStatus;
    if (found?.commit === undefined || (verdict !== PASSED && verdict !== FAILED)) {
      return undefined;
    }
    const status = verdict === PASSED ? 'PASSED' : 'FAILED';
    return { sha: found.commit.sha, status, failedConditions: [] };
  }

  /** Empty when a newer analysis has passed meanwhile: its conditions are not this commit's. */
  async #failedConditions(pr: number): Promise<readonly GateCondition[]> {
    const path = '/api/qualitygates/project_status';
    const request = sonarRequest(this.#connection, 'sonar.project_status', path, {
      projectKey: this.#connection.projectKey,
      pullRequest: String(pr),
    });
    const { projectStatus } = await getJson(this.#http, request, projectStatusSchema);
    if (projectStatus.status !== FAILED) {
      return Object.freeze([]);
    }
    return Object.freeze(
      projectStatus.conditions
        .filter((condition) => condition.status === FAILED)
        .map(({ metricKey, actualValue, errorThreshold }) =>
          Object.freeze({ metric: metricKey, actual: actualValue, threshold: errorThreshold }),
        ),
    );
  }
}
