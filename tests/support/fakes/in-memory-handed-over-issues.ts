import type { HandedOverIssues } from '../../../src/domain/ports/handed-over-issues.ts';
import { settle } from './settle.ts';

/** The hand-overs of every night, in a map. */
export class InMemoryHandedOverIssues implements HandedOverIssues {
  private readonly dates = new Map<string, string>();

  public all(): Promise<ReadonlyMap<string, string>> {
    return settle(() => new Map(this.dates));
  }

  public add(key: string, at: string): Promise<void> {
    return settle(() => {
      this.dates.set(key, at);
    });
  }
}
