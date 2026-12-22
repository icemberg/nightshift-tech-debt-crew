import { NightShiftError, RateLimitedError, TransientError } from '../../domain/errors.ts';
import type { Service, ServiceHealth } from '../../domain/ports/service-health.ts';

/** Asks one service something cheap. It throws the typed error of its adapter when that fails. */
export interface ServiceProbe {
  readonly service: Exclude<Service, 'internet'>;
  readonly ask: () => Promise<unknown>;
}

const LOCAL: ReadonlySet<Service> = new Set<Service>(['docker']);
// What an adapter says when it got no answer at all, rather than a bad one.
const NO_ANSWER: ReadonlySet<string> = new Set([
  'HTTP_NETWORK',
  'HTTP_TIMEOUT',
  'GH_UNAVAILABLE',
  'GH_TIMEOUT',
]);

interface Finding {
  readonly service: Service;
  readonly isDown: boolean;
  readonly gaveNoAnswer: boolean;
}

/** Asks every service in turn. When none of the remote ones answers at all, it is the internet that is down. */
export class ProbedServiceHealth implements ServiceHealth {
  readonly #probes: readonly ServiceProbe[];

  public constructor(probes: readonly ServiceProbe[]) {
    this.#probes = probes;
  }

  public async down(): Promise<readonly Service[]> {
    const findings: Finding[] = [];
    for (const probe of this.#probes) {
      findings.push(await findingOf(probe));
    }
    const remote = findings.filter(({ service }) => !LOCAL.has(service));
    const local = findings.filter(({ service }) => LOCAL.has(service));
    const isOffline = remote.length > 1 && remote.every(({ gaveNoAnswer }) => gaveNoAnswer);
    const down: readonly Service[] = isOffline ? ['internet'] : downIn(remote);
    return Object.freeze([...down, ...downIn(local)]);
  }
}

async function findingOf({ service, ask }: ServiceProbe): Promise<Finding> {
  try {
    await ask();
    return { service, isDown: false, gaveNoAnswer: false };
  } catch (error) {
    const code = error instanceof NightShiftError ? error.code : '';
    const isOutage = error instanceof TransientError && !(error instanceof RateLimitedError);
    const isDown = isOutage || code === 'DOCKER_NOT_RUNNING';
    return { service, isDown, gaveNoAnswer: isDown && NO_ANSWER.has(code) };
  }
}

function downIn(findings: readonly Finding[]): readonly Service[] {
  return findings.filter(({ isDown }) => isDown).map(({ service }) => service);
}
