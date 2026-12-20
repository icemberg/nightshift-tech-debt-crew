/** One thing the crew needs before a night can start. */
export interface SetupCheck {
  readonly name: string;
  /** Says in a few words what it found, or throws an error that says what is wrong. */
  readonly run: () => Promise<string | CheckWarning>;
}

/** A finding a night can start with, but that may spoil it. */
export interface CheckWarning {
  readonly warning: string;
}

export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  /** Set when the check passed with a warning. */
  readonly warn?: true;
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
    const found = await run();
    return Object.freeze(
      typeof found === 'string'
        ? { name, ok: true, detail: found }
        : { name, ok: true, warn: true, detail: found.warning },
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return Object.freeze({ name, ok: false, detail });
  }
}
