/** Collects a stream but keeps only its last `maxBytes`: the end of a build log says what failed. */
export class OutputTail {
  readonly #maxBytes: number;
  #chunks: Buffer[] = [];
  #kept = 0;
  #truncated = false;

  public constructor(maxBytes: number) {
    this.#maxBytes = maxBytes;
  }

  public get truncated(): boolean {
    return this.#truncated;
  }

  public add(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#kept += chunk.length;
    // Compact only at twice the limit, so a chatty process does not copy the buffer on every chunk.
    if (this.#kept > 2 * this.#maxBytes) {
      this.#compact();
    }
  }

  public text(): string {
    this.#compact();
    return Buffer.concat(this.#chunks).toString('utf8');
  }

  #compact(): void {
    if (this.#kept <= this.#maxBytes) {
      return;
    }
    const tail = Buffer.concat(this.#chunks).subarray(-this.#maxBytes);
    this.#chunks = [Buffer.from(tail)];
    this.#kept = tail.length;
    this.#truncated = true;
  }
}
