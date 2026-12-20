import { NightShiftError } from '../../domain/errors.ts';

/**
 * Keeps the real error of a failed tool for the shift loop, and gives the model only a fixed code: an
 * error's message can hold text from outside. After the first failure no tool of the run acts again, so a
 * model cannot retry its way past it. The crew runs one agent at a time, so one slot is enough.
 */
export class ToolErrors {
  #failure: { readonly error: unknown } | undefined;

  /** The first error since the last call, or undefined. Clears it for the next run. */
  public take(): unknown {
    const error = this.#failure?.error;
    this.#failure = undefined;
    return error;
  }

  public async guard<T>(work: () => Promise<T>): Promise<T> {
    if (this.#failure === undefined) {
      try {
        return await work();
      } catch (error) {
        this.#failure = { error };
      }
    }
    throw new Error(`The tool failed (${codeOf(this.#failure.error)}). Stop: the crew handles it.`);
  }
}

function codeOf(error: unknown): string {
  return error instanceof NightShiftError ? error.code : 'UNEXPECTED_ERROR';
}
