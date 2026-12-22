/**
 * Why a task went to a human. `fix`: the crew worked on it and the fix did not hold, or needs a decision.
 * `crew`: the crew itself failed or stopped, which says nothing about the issue. `outage`: nor does a failure of
 * the world outside.
 */
export const HAND_OVER_CAUSES = ['fix', 'crew', 'outage'] as const;

export type HandOverCause = (typeof HAND_OVER_CAUSES)[number];
