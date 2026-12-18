import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import type { GateAnalysis } from '../../src/domain/policies/gate-result.ts';
import { closeServer, listenOnLoopback, sendJson } from './http-stub.ts';

/** One issue as SonarQube's /api/issues/search returns it (the fields the crew reads). */
export interface SonarApiIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity?: string | undefined;
  /** `<projectKey>:<path>`. */
  readonly component: string;
  readonly line?: number | undefined;
  readonly message: string;
  readonly effort?: string | undefined;
  readonly type?: string | undefined;
  readonly status: string;
  readonly impacts?: readonly { readonly softwareQuality: string; readonly severity: string }[];
  readonly cleanCodeAttribute?: string | undefined;
}

export interface StubSonarScenario {
  /** The only token the stub accepts, as `Authorization: Bearer <token>`. */
  readonly token: string;
  readonly projectKey: string;
  readonly issues?: readonly SonarApiIssue[];
  /** Analyses per pull request key, served one per gate call; the last one repeats. */
  readonly analyses?: Readonly<Record<string, readonly GateAnalysis[]>>;
}

/** A request as the stub saw it. The token itself is never recorded, only whether it matched. */
export interface StubSonarRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly authorized: boolean;
}

interface ScriptedFailure {
  readonly status: number;
  remaining: number;
}

type Reply = readonly [status: number, body: unknown];

const MAX_PAGE_SIZE = 500;

/** A SonarQube Web API stub on a loopback port, serving scenario data in the real API's shape. */
export class StubSonarServer {
  public readonly url: string;
  private readonly server: Server;
  private readonly scenario: StubSonarScenario;
  private issues: readonly SonarApiIssue[];
  private readonly analyses: Map<string, readonly GateAnalysis[]>;
  private readonly served = new Map<string, number>();
  private readonly current = new Map<string, GateAnalysis>();
  private readonly log: StubSonarRequest[] = [];
  private readonly failures: ScriptedFailure[] = [];

  private constructor(server: Server, url: string, scenario: StubSonarScenario) {
    this.server = server;
    this.url = url;
    this.scenario = scenario;
    this.issues = scenario.issues ?? [];
    this.analyses = new Map(Object.entries(scenario.analyses ?? {}));
  }

  public static async start(scenario: StubSonarScenario): Promise<StubSonarServer> {
    const { server, origin } = await listenOnLoopback();
    const stub = new StubSonarServer(server, origin, scenario);
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      stub.handle(request, response);
    });
    return stub;
  }

  /** Makes these the only issues SonarQube knows. */
  public setIssues(issues: readonly SonarApiIssue[]): void {
    this.issues = [...issues];
  }

  /** SonarQube finishes these analyses of the pull request, after any scripted before. */
  public analyse(pr: number | string, ...analyses: GateAnalysis[]): void {
    const key = String(pr);
    this.analyses.set(key, [...(this.analyses.get(key) ?? []), ...analyses]);
  }

  /** The analysis the last gate call for this pull request served, SHA included. */
  public currentAnalysis(pr: number | string): GateAnalysis | undefined {
    return this.current.get(String(pr));
  }

  /** The next `times` requests fail with this HTTP status, before any other check. */
  public failNext(status: number, times: number): void {
    this.failures.push({ status, remaining: times });
  }

  public requests(): readonly StubSonarRequest[] {
    return [...this.log];
  }

  public close(): Promise<void> {
    return closeServer(this.server);
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', this.url);
    const authorized = request.headers.authorization === `Bearer ${this.scenario.token}`;
    this.log.push(
      Object.freeze({
        method: request.method ?? 'GET',
        path: url.pathname,
        query: Object.freeze(Object.fromEntries(url.searchParams)),
        authorized,
      }),
    );
    const [status, body] = this.reply(url, authorized);
    sendJson(response, status, body);
  }

  private reply(url: URL, authorized: boolean): Reply {
    const failure = this.failures.at(0);
    if (failure !== undefined) {
      failure.remaining -= 1;
      if (failure.remaining <= 0) {
        this.failures.shift();
      }
      return [failure.status, errors('Scripted failure')];
    }
    if (!authorized) {
      return [401, errors('Not authorized')];
    }
    if (url.pathname === '/api/issues/search') {
      return this.issuesPage(url.searchParams);
    }
    if (url.pathname === '/api/qualitygates/project_status') {
      return this.gateStatus(url.searchParams);
    }
    return [404, errors(`Unknown route ${url.pathname}`)];
  }

  private issuesPage(params: URLSearchParams): Reply {
    const project = params.get('projects') ?? params.get('componentKeys');
    if (project === null) {
      return [400, errors('The projects parameter is missing')];
    }
    const page = positiveInt(params.get('p'), 1);
    const size = Math.min(positiveInt(params.get('ps'), 100), MAX_PAGE_SIZE);
    const statuses = params.get('issueStatuses')?.split(',');
    const matching = this.issues.filter(
      (issue) =>
        (issue.component === project || issue.component.startsWith(`${project}:`)) &&
        (statuses?.includes(issue.status) ?? true),
    );
    const total = matching.length;
    return [
      200,
      {
        total,
        p: page,
        ps: size,
        paging: { pageIndex: page, pageSize: size, total },
        issues: matching.slice((page - 1) * size, page * size),
        components: [],
      },
    ];
  }

  private gateStatus(params: URLSearchParams): Reply {
    const pr = params.get('pullRequest');
    if (params.get('projectKey') !== this.scenario.projectKey || pr === null) {
      return [404, errors('Project or pull request not found')];
    }
    const analyses = this.analyses.get(pr) ?? [];
    const position = this.served.get(pr) ?? 0;
    const analysis = analyses.at(Math.min(position, analyses.length - 1));
    if (analysis === undefined) {
      return [200, { projectStatus: { status: 'NONE', conditions: [] } }];
    }
    this.served.set(pr, position + 1);
    this.current.set(pr, analysis);
    const conditions = analysis.failedConditions.map((condition) => ({
      status: 'ERROR',
      metricKey: condition.metric,
      comparator: 'LT',
      errorThreshold: condition.threshold,
      actualValue: condition.actual,
    }));
    const status = analysis.status === 'PASSED' ? 'OK' : 'ERROR';
    return [200, { projectStatus: { status, conditions } }];
  }
}

function errors(message: string): unknown {
  return { errors: [{ msg: message }] };
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
