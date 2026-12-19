/** One thing the crew needs before a night can start. */
export interface SetupCheck {
  readonly name: string;
  /** Says in a few words what it found, or throws an error that says what is wrong. */
  readonly run: () => Promise<string>;
}

export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  /** What the check found, or what is wrong. It can quote a tool, so it is untrusted text. */
  readonly detail: string;
}

/** Runs every check, one after the other: a failed one never hides the others. */
export async function runChecks(checks: readonly SetupCheck[]): Promise<readonly CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    results.push(await resultOf(check));
  }
  return Object.freeze(results);
}

async function resultOf({ name, run }: SetupCheck): Promise<CheckResult> {
  try {
    return Object.freeze({ name, ok: true, detail: await run() });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return Object.freeze({ name, ok: false, detail });
  }
}
