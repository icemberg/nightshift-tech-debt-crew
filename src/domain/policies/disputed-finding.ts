/** Put before a reason that says SonarQube is wrong. Nobody has checked that claim yet. */
export const UNVERIFIED_DISPUTE = "Unverified: disputes SonarQube's finding.";

/** What a reason says when it calls the finding itself wrong. In lower case, with single spaces and plain quotes. */
export const DISPUTE_PHRASES: readonly string[] = Object.freeze([
  'false positive',
  'false alarm',
  ...['premise does not hold', "premise doesn't hold"],
  ...['rule does not apply', "rule doesn't apply"],
  ...['sonarqube is wrong', 'sonarqube is mistaken', 'finding is wrong'],
  ...['report is stale', 'issue is stale'],
  ...['wrongly flagged', 'incorrectly flagged'],
  ...['not a real issue', 'not a real problem'],
]);

/**
 * Marks a reason that disputes the finding: its author says so (`isDisputed`), or it holds one of the phrases,
 * since an agent may not notice that it does. On the first night three such claims about time zones were untrue.
 */
export function markDispute(reason: string, isDisputed: boolean): string {
  if (reason.startsWith(UNVERIFIED_DISPUTE)) {
    return reason;
  }
  const plain = reason
    .toLowerCase()
    .replaceAll(/[\u2018\u2019]/g, "'")
    .replaceAll(/[\s-]+/g, ' ');
  return isDisputed || DISPUTE_PHRASES.some((phrase) => plain.includes(phrase))
    ? `${UNVERIFIED_DISPUTE} ${reason}`
    : reason;
}
