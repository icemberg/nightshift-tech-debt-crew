import type { SonarIssue } from '../../domain/model/sonar-issue.ts';
import { branchFor, isSafeIssueKey } from '../../domain/policies/branch-policy.ts';
import { isBudgetReached, nightSpend } from '../../domain/policies/budget.ts';
import type { IssueSpecification } from '../../domain/policies/issue-specification.ts';
import { leftOutRules, ruleRecords, type RuleRecord } from '../../domain/policies/rule-record.ts';
import { roomInRound } from '../../domain/policies/scout-round.ts';
import type { HandedOverIssues } from '../../domain/ports/handed-over-issues.ts';
import type { IssueSource } from '../../domain/ports/issue-source.ts';
import type { PullRequestHost } from '../../domain/ports/pull-request-host.ts';
import type { RunLog } from '../../domain/ports/run-log.ts';
import type { TaskLedger } from '../../domain/ports/task-ledger.ts';
import type { Workspace } from '../../domain/ports/workspace.ts';

/** Only the methods that read, so this use case cannot change the ledger, the log or GitHub. */
export interface ListCandidatesPorts {
  readonly issueSource: IssueSource;
  readonly ledger: Pick<TaskLedger, 'all'>;
  readonly runLog: Pick<RunLog, 'readAll'>;
  readonly workspace: Pick<Workspace, 'publishedBranches'>;
  readonly pullRequests: Pick<PullRequestHost, 'findOpen'>;
  readonly handedOver: Pick<HandedOverIssues, 'all'>;
}

export interface ListCandidatesOptions {
  /** The safe-issue policy (ARCHITECTURE.md §5.3). */
  readonly policy: IssueSpecification;
  readonly maxTasksPerNight: number;
  readonly maxTasksPerScout: number;
  readonly maxRunUsd: number;
}

/** Why issues were left out. */
export interface SelectionCounts {
  /** Issues already in the ledger, or repeated in the list. */
  readonly alreadyKnown: number;
  /** Issues the policy refused, or whose key is unsafe. */
  readonly rejected: number;
  /** Issues whose branch or open pull request, from an earlier night, is still on the code host. */
  readonly alreadyPublished: number;
  /** Issues a night handed to a human, which SonarQube has not updated since. */
  readonly handedOver: number;
  /** Issues of a rule whose fixes failed too often in a row tonight (`leftOutRules`). */
  readonly ruleLeftOut: number;
  /** New, safe issues left for a later round tonight because MAX_TASKS_PER_SCOUT was reached. */
  readonly overRoundCap: number;
  /** New, safe issues left out because MAX_TASKS_PER_NIGHT was reached. */
  readonly overCap: number;
  readonly budgetReached: boolean;
}

export interface CandidateList extends SelectionCounts {
  /** The issues that may be queued now, in SonarQube's order. */
  readonly candidates: readonly SonarIssue[];
  /** How the rules went tonight, for the Scout. */
  readonly records: readonly RuleRecord[];
}

const NOTHING_LEFT_OUT = Object.freeze({
  alreadyKnown: 0,
  alreadyPublished: 0,
  handedOver: 0,
  ruleLeftOut: 0,
  overRoundCap: 0,
  overCap: 0,
});

const BUDGET_REACHED: CandidateList = Object.freeze({
  candidates: Object.freeze([]),
  records: Object.freeze([]),
  ...NOTHING_LEFT_OUT,
  rejected: 0,
  budgetReached: true,
});

/** What the records say about the issues to leave out. */
interface Known {
  readonly keys: ReadonlySet<string>;
  readonly branches: ReadonlySet<string>;
  readonly handedOver: ReadonlyMap<string, string>;
  readonly rulesLeftOut: ReadonlySet<string>;
}

/** How many more issues may be queued, now and tonight. */
interface Room {
  readonly inRound: number;
  readonly inNight: number;
}

/**
 * Selects the new, safe issues that may be queued now (ARCHITECTURE.md §7). Read only. The tasks in the
 * ledger count against MAX_TASKS_PER_NIGHT, and those of the last Scout round against MAX_TASKS_PER_SCOUT,
 * so both caps hold across restarts. Each night has a ledger of its own, so what earlier nights did is read
 * from the code host: an issue whose branch or open pull request is still there is left out, and its fix is
 * never paid for twice. So is an issue that a night handed to a human, until SonarQube updates it, and every issue
 * of a rule whose fixes failed twice in a row tonight. Selects nothing, and asks nothing outside, once the budget
 * is reached.
 */
export class ListCandidates {
  readonly #ports: ListCandidatesPorts;
  readonly #options: ListCandidatesOptions;

  public constructor(ports: ListCandidatesPorts, options: ListCandidatesOptions) {
    this.#ports = ports;
    this.#options = options;
  }

  public async execute(): Promise<CandidateList> {
    const { issueSource, ledger, runLog, workspace, handedOver } = this.#ports;
    const { policy, maxRunUsd, maxTasksPerNight, maxTasksPerScout } = this.#options;
    const events = await runLog.readAll();
    if (isBudgetReached(nightSpend(events), maxRunUsd)) {
      return BUDGET_REACHED;
    }
    const issues = await issueSource.listOpenIssues();
    const safe = issues.filter((issue) => isSafeIssueKey(issue.key) && policy.isSatisfiedBy(issue));
    const tasks = await ledger.all();
    const known: Known = {
      keys: new Set(tasks.map((task) => task.issue.key)),
      branches: new Set(await workspace.publishedBranches()),
      handedOver: await handedOver.all(),
      rulesLeftOut: new Set(leftOutRules(tasks).map(({ rule }) => rule)),
    };
    const room = {
      inRound: roomInRound(events, tasks.length, maxTasksPerScout),
      inNight: Math.max(0, maxTasksPerNight - tasks.length),
    };
    const selection = await this.#select(safe, known, room);
    const rejected = issues.length - safe.length;
    return Object.freeze({ ...selection, rejected, records: ruleRecords(tasks) });
  }

  async #select(
    safeIssues: readonly SonarIssue[],
    known: Known,
    room: Room,
  ): Promise<Omit<CandidateList, 'rejected' | 'records'>> {
    const seen = new Set(known.keys);
    const candidates: SonarIssue[] = [];
    const counts = { ...NOTHING_LEFT_OUT };
    for (const issue of safeIssues) {
      if (seen.has(issue.key)) {
        counts.alreadyKnown += 1;
      } else if (waitsForHuman(issue, known.handedOver)) {
        counts.handedOver += 1;
      } else if (known.rulesLeftOut.has(issue.rule)) {
        counts.ruleLeftOut += 1;
      } else if (candidates.length + counts.overRoundCap >= room.inNight) {
        counts.overCap += 1;
      } else if (candidates.length >= room.inRound) {
        counts.overRoundCap += 1;
      } else if (await this.#isPublished(branchFor(issue.key), known.branches)) {
        counts.alreadyPublished += 1;
      } else {
        seen.add(issue.key);
        candidates.push(issue);
      }
    }
    return { candidates: Object.freeze(candidates), ...counts, budgetReached: false };
  }

  /** Asks for a pull request only when the branch is not there: that is one more call for each issue. */
  async #isPublished(branch: string, published: ReadonlySet<string>): Promise<boolean> {
    return published.has(branch) || (await this.#ports.pullRequests.findOpen(branch)) !== undefined;
  }
}

/** True until SonarQube has updated the issue after its hand-over. An unknown date proves no update. */
function waitsForHuman(
  { key, updatedAt }: SonarIssue,
  handedOver: ReadonlyMap<string, string>,
): boolean {
  const at = handedOver.get(key);
  return at !== undefined && !(Date.parse(updatedAt ?? '') > Date.parse(at));
}
