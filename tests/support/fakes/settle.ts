/** Runs synchronous fake logic as a port call: its result resolves, and anything it throws rejects. */
export function settle<T>(work: () => T): Promise<T> {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error as Error);
  }
}
