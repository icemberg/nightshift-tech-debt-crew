import { TruncationLimitError } from '../errors.ts';

/** Added where untrusted text was cut, so a reader (or model) sees that something is missing. */
export const TRUNCATION_MARKER = '\n[truncated]';

/** Smallest budget that leaves useful room next to the marker. Config enforces it too. */
export const MIN_UNTRUSTED_TEXT_CHARS = 100;

export interface TruncatedText {
  readonly text: string;
  readonly truncated: boolean;
  readonly originalLength: number;
}

/**
 * Cuts untrusted text (issue messages, code, test output) to at most `maxChars` UTF-16 units,
 * marker included, without splitting a surrogate pair.
 *
 * @throws TruncationLimitError when maxChars is not a whole number of at least
 *   MIN_UNTRUSTED_TEXT_CHARS.
 */
export function truncateUntrusted(text: string, maxChars: number): TruncatedText {
  if (!Number.isInteger(maxChars) || maxChars < MIN_UNTRUSTED_TEXT_CHARS) {
    throw new TruncationLimitError(maxChars, MIN_UNTRUSTED_TEXT_CHARS);
  }
  if (text.length <= maxChars) {
    return Object.freeze({ text, truncated: false, originalLength: text.length });
  }
  const end = cutPoint(text, maxChars - TRUNCATION_MARKER.length);
  return Object.freeze({
    text: `${text.slice(0, end)}${TRUNCATION_MARKER}`,
    truncated: true,
    originalLength: text.length,
  });
}

/**
 * Untrusted text as a labelled block for a prompt. Every `<` in it becomes `&lt;`, so no text inside
 * can close the block or open another one. `label` is a fixed name from our own code, never outside
 * text. The text between the tags is at most `maxChars` long, marker included.
 *
 * @throws TruncationLimitError as truncateUntrusted does.
 */
export function untrustedBlock(label: string, text: string, maxChars: number): string {
  const inner = truncateUntrusted(text.replaceAll('<', '&lt;'), maxChars).text;
  return `<${label}>\n${inner}\n</${label}>`;
}

function cutPoint(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  const isHighSurrogate = last >= 0xd800 && last <= 0xdbff;
  return isHighSurrogate ? end - 1 : end;
}
