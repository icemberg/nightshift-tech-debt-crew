import type { CandidateList } from '../application/use-cases/list-candidates.ts';
import type { SonarIssue } from '../domain/model/sonar-issue.ts';

/**
 * The issues one Scout run may choose from. Code fills it before the run, so a key the model makes up, or
 * remembers from text it read, matches nothing.
 */
export class CandidateBoard {
  readonly #list: () => Promise<CandidateList>;
  #issues: readonly SonarIssue[] = [];

  public constructor(list: () => Promise<CandidateList>) {
    this.#list = list;
  }

  public get issues(): readonly SonarIssue[] {
    return this.#issues;
  }

  /** Asks for the current candidates again and keeps them. */
  public async refresh(): Promise<CandidateList> {
    this.#issues = [];
    const list = await this.#list();
    this.#issues = list.candidates;
    return list;
  }
}
