import {
  gateResultForCommit,
  type GateAnalysis,
  type GateResult,
} from '../../../src/domain/policies/gate-result.ts';
import type { GateQuery, QualityGate } from '../../../src/domain/ports/quality-gate.ts';
import { settle } from './settle.ts';

/**
 * Serves scripted SonarQube analyses per pull request. Each status call moves on to the next
 * analysis and the last one repeats; a PR with none has no analysis yet. The commit rule is the
 * domain's gateResultForCommit, the same one the real adapter uses.
 */
export class FakeQualityGate implements QualityGate {
  private readonly analyses = new Map<number, readonly GateAnalysis[]>();
  private readonly served = new Map<number, number>();
  private readonly received: GateQuery[] = [];

  public status(query: GateQuery): Promise<GateResult> {
    return settle(() => {
      this.received.push(Object.freeze({ ...query }));
      const analyses = this.analyses.get(query.pr) ?? [];
      const position = this.served.get(query.pr) ?? 0;
      if (analyses.length > 0) {
        this.served.set(query.pr, position + 1);
      }
      return gateResultForCommit(query.sha, analyses.at(Math.min(position, analyses.length - 1)));
    });
  }

  /** SonarQube finishes these analyses of the pull request, after any scripted before. */
  public analyse(pr: number, ...analyses: GateAnalysis[]): void {
    this.analyses.set(pr, [...(this.analyses.get(pr) ?? []), ...analyses]);
  }

  public queries(): readonly GateQuery[] {
    return [...this.received];
  }
}
