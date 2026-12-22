// The Reporter's own words in the morning report. Code writes every number, name and place next to them.

export const MAX_NARRATIVE_CHARS = 600;

/** No digit, no slash, and a dot only where a sentence ends: so no count, no file name and no path. */
export const PLAIN_NARRATIVE = /^(?:[^0-9/\\.]|\.(?:[\s"').]|$))+$/;
