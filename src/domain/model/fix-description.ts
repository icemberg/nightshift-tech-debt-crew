/** What the Fixer says about a committed fix, for its pull request: text from a model, so it is untrusted. */
export interface FixDescription {
  /** What changed, for the title. */
  readonly change: string;
  /** What could go wrong in the code while the issue was there. Never about the tests or their checks. */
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

/**
 * Words about the tests, compiling, running or checks. The crew runs those itself and the pull request says how they
 * went, so a risk that talks about them can only contradict it, as PR #43 of 2026-12-22 did.
 */
export const ABOUT_CHECKS =
  /\b(?:tests?|tested|testing|compil\w*|run|runs|ran|running|checks?|checked|checking)\b/i;

/** Letters, digits and a few signs: nothing that GitHub reads as more than text. */
export const PLAIN_CHANGE = /^[A-Za-z0-9 .,()'_-]+$/;
