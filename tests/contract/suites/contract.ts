import { afterEach, beforeEach } from 'vitest';

/** A port under a contract test, the driver that arranges its outside world, and its cleanup. */
export interface ContractSubject<Port, Driver = undefined> {
  readonly port: Port;
  readonly driver: Driver;
  readonly cleanup?: (() => Promise<void>) | undefined;
}

/** Creates a fresh subject before every test and cleans it up after; returns its accessor. */
export function subjectPerTest<Port, Driver>(
  create: () => Promise<ContractSubject<Port, Driver>>,
): () => ContractSubject<Port, Driver> {
  let current: ContractSubject<Port, Driver> | undefined;
  beforeEach(async () => {
    current = await create();
  });
  afterEach(async () => {
    await current?.cleanup?.();
    current = undefined;
  });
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
