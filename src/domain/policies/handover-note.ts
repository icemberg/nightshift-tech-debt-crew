import { inertMarkdown } from './inert-markdown.ts';

/** The label of a pull request whose issue a person must decide about. */
export const NEEDS_HUMAN_LABEL = Object.freeze({
  name: 'needs-human',
  color: 'D93F0B',
  description: 'The Tech Debt Night Crew handed this to a person',
});

const MAX_REASON_CHARS = 1_000;

/** A comment that says once per attempt why the crew stopped, found again by its hidden marker. */
export interface HandOverNote {
  readonly marker: string;
  readonly text: string;
}

/** The key is a safe issue key, so it can stand in the HTML comment. The reason is from outside. */
export function handOverNote(
  key: string,
  attempt: number,
  reason: string | undefined,
): HandOverNote {
  const marker = `<!-- nightshift-handover ${key}/${String(attempt)} -->`;
  const why = inertMarkdown(reason ?? 'no reason was recorded', MAX_REASON_CHARS);
  const lines = [
    marker,
    '**This needs a person.** The Tech Debt Night Crew stopped working on it.',
    why,
  ];
  return Object.freeze({ marker, text: lines.join('\n\n') });
}
