// Text from outside in public Markdown: shown as it is, with nothing that GitHub acts on.

// Line breaks and invisible characters: they could start a heading, or hide or reorder text.
const INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
// Mentions, links, HTML, and references such as `closes #12`. In a code span GitHub leaves all of them alone.
const ACTIVE = /[@<>]|:\/\/|www\.|#\d|\bGH-\d/i;
const MARKUP = /[\\*_[\]~$&|]/g;
/** What makes a list, a heading or a rule at the start of a paragraph. */
const BLOCK_START = /^(\d*)([-+=#.)])/;
const MARKER = ' [truncated]';

/** The text as one inert paragraph of at most `maxChars` characters, before the marks that make it inert. */
export function inertMarkdown(text: string, maxChars: number): string {
  const characters = Array.from(oneLine(text));
  const kept = characters.slice(0, maxChars).join('').trimEnd();
  const inert = kept
    .split(' ')
    .map((word) => (ACTIVE.test(word) ? codeSpan(word) : word.replaceAll(MARKUP, String.raw`\$&`)))
    .join(' ')
    .replace(BLOCK_START, String.raw`$1\$2`);
  return characters.length > maxChars ? `${inert}${MARKER}` : inert;
}

/** The text in a code span it cannot end. */
export function codeSpan(text: string): string {
  const inner = oneLine(text);
  return `\`${inner === '' ? ' ' : inner}\``;
}

function oneLine(text: string): string {
  return text.replaceAll(INVISIBLE, ' ').replaceAll('`', "'").trim();
}
