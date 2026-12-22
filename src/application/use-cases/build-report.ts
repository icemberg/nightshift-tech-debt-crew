import { InfrastructureError } from '../../domain/errors.ts';
import type { FixTaskState } from '../../domain/model/fix-task.ts';
import {
  readyEntry,
  type CarefulReviews,
  type FlaggedPullRequest,
} from '../../domain/model/night-summary.ts';
import { nightTimeline } from '../../domain/policies/night-timeline.ts';
import { nightTroubles } from '../../domain/policies/night-troubles.ts';
import type { NoGamingPolicy } from '../../domain/policies/no-gaming-policy.ts';
import { reportRecord, type ReportRecord } from '../../domain/policies/report-record.ts';
import type { Report } from '../../domain/ports/report-publisher.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { Workspace } from '../../domain/ports/workspace.ts';
import type { BuildNightSummary } from './build-night-summary.ts';

export interface BuildReportPorts {
  readonly ledger: Pick<TaskLedger, 'all'>;
  readonly runLog: Pick<RunLog, 'readAll'>;
  readonly workspace: Pick<Workspace, 'recordedFix'>;
}

export interface BuildReportOptions {
  /** One line per agent: the model and the prompt version of this shift. */
  readonly crew: readonly string[];
  readonly noGaming: NoGamingPolicy;
}

/**
 * Builds the one model of the morning report from the ledger, the run log and the commits of the pull requests
 * (ARCHITECTURE.md §10). Reads only, so it says the same however often it runs.
 */
export class BuildReport {
  readonly #ports: BuildReportPorts;
  readonly #summary: BuildNightSummary;
  readonly #options: BuildReportOptions;

  public constructor(
    ports: BuildReportPorts,
    summary: BuildNightSummary,
    options: BuildReportOptions,
  ) {
    this.#ports = ports;
    this.#summary = summary;
    this.#options = options;
  }

  /** The report of the shift that runs now. */
  public execute(input: { readonly id: string; readonly narrative: string }): Promise<Report> {
    const { crew } = this.#options;
    return this.#build(input.id, { narrative: input.narrative, crew }, false);
  }

  /** The report of an earlier night, with the words and the crew its log recorded. */
  public async rebuild(id: string): Promise<Report> {
    return this.#build(id, reportRecord(await this.#ports.runLog.readAll()), true);
  }

  async #build(id: string, words: ReportRecord, isBuiltAfterwards: boolean): Promise<Report> {
    const summary = await this.#summary.execute();
    const tasks = await this.#ports.ledger.all();
    const events = await this.#ports.runLog.readAll();
    return Object.freeze({
      id,
      summary,
      troubles: nightTroubles(tasks, events),
      timeline: nightTimeline(tasks, events),
      reviews: await this.#reviews(tasks),
      ...words,
      isBuiltAfterwards,
    });
  }

  /** Runs today's rules over what each pull request changed. A night before a rule may have let it pass. */
  async #reviews(tasks: readonly FixTaskState[]): Promise<CarefulReviews> {
    const flagged: FlaggedPullRequest[] = [];
    let unchecked = 0;
    for (const task of tasks.filter(({ pullRequestUrl }) => pullRequestUrl !== undefined)) {
      const reasons = await this.#reasonsAgainst(task);
      unchecked += reasons === undefined ? 1 : 0;
      if (reasons !== undefined && reasons.length > 0) {
        flagged.push({ ...readyEntry(task), reasons });
      }
    }
    return Object.freeze({ flagged, unchecked });
  }

  /** Undefined when the commit cannot be read: the report is worth more than one answer. */
  async #reasonsAgainst({ issue, attempts }: FixTaskState): Promise<readonly string[] | undefined> {
    const sha = attempts.findLast(({ commitSha }) => commitSha !== undefined)?.commitSha;
    try {
      const fix = sha === undefined ? undefined : await this.#ports.workspace.recordedFix(sha);
      if (fix === undefined) {
        return undefined;
      }
      const context = { issuePath: issue.component, testFileTexts: fix.testFileTexts };
      const rules = this.#options.noGaming.check(fix.diff, context).map(({ rule }) => rule);
      return [...new Set(rules)].map(reasonFor);
    } catch (error) {
      if (error instanceof InfrastructureError && error.code !== 'INTERRUPTED') {
        return undefined;
      }
      throw error;
    }
  }
}

function reasonFor(rule: string): string {
  return rule === 'ASSERTION_VALUE_CHANGED' ? 'changes expected values' : `breaks the rule ${rule}`;
}
