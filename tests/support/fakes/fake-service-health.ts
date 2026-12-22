import type { Service, ServiceHealth } from '../../../src/domain/ports/service-health.ts';
import type { FixedClock } from './fixed-clock.ts';
import { settle } from './settle.ts';

/** Every service answers, except those a test takes down for a time of the fixed clock. */
export class FakeServiceHealth implements ServiceHealth {
  public checks = 0;
  private readonly clock: FixedClock;
  private until = 0;
  private broken: readonly Service[] = [];

  public constructor(clock: FixedClock) {
    this.clock = clock;
  }

  public down(): Promise<readonly Service[]> {
    return settle(() => {
      this.checks += 1;
      return this.isDown ? this.broken : [];
    });
  }

  /** Takes the services down from now on, for this long. */
  public breakFor(ms: number, ...services: Service[]): void {
    this.until = this.clock.now().getTime() + ms;
    this.broken = services;
  }

  public get isDown(): boolean {
    return this.clock.now().getTime() < this.until;
  }
}
