/** What the Fixer says about a committed fix, for its pull request: text from a model, so it is untrusted. */
export interface FixDescription {
  /** What changed, for the title. */
  readonly change: string;
  /** What could go wrong while the issue was there. */
  readonly risk: string;
  readonly summary: string;
  /** What the program now does differently, when it does. */
  readonly behaviourChange?: string | undefined;
}

/** The most characters of each part. */
export const DESCRIPTION_LIMITS = Object.freeze({
  change: 60,
  risk: 200,
  summary: 400,
  behaviourChange: 200,
});

/** Letters, digits and a few signs: nothing that GitHub reads as more than text. */
export const PLAIN_CHANGE = /^[A-Za-z0-9 .,()'_-]+$/;
