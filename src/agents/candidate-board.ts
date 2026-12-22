import type { CandidateList } from '../application/use-cases/list-candidates.ts';
import type { SonarIssue } from '../domain/model/sonar-issue.ts';
import type { RuleRecord } from '../domain/policies/rule-record.ts';

/**
 * The issues one Scout run may choose from. Code fills it before the run, so a key the model makes up, or
 * remembers from text it read, matches nothing.
 */
export class CandidateBoard {
  readonly #list: () => Promise<CandidateList>;
  #issues: readonly SonarIssue[] = [];
  #records: readonly RuleRecord[] = [];

  public constructor(list: () => Promise<CandidateList>) {
    this.#list = list;
  }

  public get issues(): readonly SonarIssue[] {
    return this.#issues;
  }

  /** How the rules went tonight. */
  public get records(): readonly RuleRecord[] {
    return this.#records;
  }

  /** Asks for the current candidates again and keeps them. */
  public async refresh(): Promise<CandidateList> {
    this.#issues = [];
    const list = await this.#list();
    this.#issues = list.candidates;
    this.#records = list.records;
    return list;
  }
}
