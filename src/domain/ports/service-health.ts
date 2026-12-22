/** What a night needs of the world outside. `internet` stands for all of the remote ones at once. */
export const SERVICES = ['internet', 'github', 'sonarqube', 'aicredits', 'docker'] as const;

export type Service = (typeof SERVICES)[number];

/**
 * Says which services do not answer (adapter: ProbedServiceHealth), so that an outage is told apart from a
 * failure of the crew's own work.
 *
 * - Down is: no connection, no answer in time, or a server error. A refused login or a rate limit is an
 *   answer, so that service is up.
 * - Errors: none. A probe that fails in another way says nothing about its service, which then counts as up.
 * - Idempotent: read only.
 * - Timeout: each probe has the one of its adapter.
 */
export interface ServiceHealth {
  /** The services that are down, in the order of SERVICES; `internet` alone in place of all remote ones. */
  down(): Promise<readonly Service[]>;
}
