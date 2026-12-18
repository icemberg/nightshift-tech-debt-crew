import { afterEach, beforeEach } from 'vitest';

/** A port under a contract test, the driver that arranges its outside world, and its cleanup. */
export interface ContractSubject<Port, Driver = undefined> {
  readonly port: Port;
  readonly driver: Driver;
  readonly cleanup?: (() => Promise<void>) | undefined;
}

export interface ContractOptions {
  /** For an adapter that starts real processes, which are slow on Windows. */
  readonly timeout?: number;
}

// Long enough to start a real git repository on a busy Windows machine.
const HOOK_TIMEOUT_MS = 60_000;

/** Creates a fresh subject before every test and cleans it up after; returns its accessor. */
export function subjectPerTest<Port, Driver>(
  create: () => Promise<ContractSubject<Port, Driver>>,
): () => ContractSubject<Port, Driver> {
  let current: ContractSubject<Port, Driver> | undefined;
  beforeEach(async () => {
    current = await create();
  }, HOOK_TIMEOUT_MS);
  afterEach(async () => {
    await current?.cleanup?.();
    current = undefined;
  }, HOOK_TIMEOUT_MS);
  return () => {
    if (current === undefined) {
      throw new Error('The contract subject exists only inside a test');
    }
    return current;
  };
}

/** The error a promise rejects with. Throws when the promise resolves instead. */
export async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}
