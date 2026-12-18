/** Runs async work one piece at a time, in the order it was given. */
export class SerialQueue {
  #last: Promise<unknown> = Promise.resolve();

  public run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#last.then(work);
    // A failure belongs to the caller that gets `result`; the next piece of work still runs.
    this.#last = result.catch(() => undefined);
    return result;
  }
}
