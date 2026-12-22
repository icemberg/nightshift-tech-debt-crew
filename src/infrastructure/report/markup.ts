// The only way to HTML in this project: text becomes markup through one tag, which escapes it.

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);
// Line breaks, and characters that nobody sees but that can hide or reorder what stands next to them.
const INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/** Text that is HTML already. Make one from a plain string only when code wrote all of it. */
export class Markup {
  public readonly text: string;

  public constructor(text: string) {
    this.text = text;
  }
}

export type MarkupValue = string | number | Markup | readonly Markup[];

/** Builds markup from a template of our own. Every string put into it is escaped, wherever it comes from. */
export function markup(template: TemplateStringsArray, ...values: readonly MarkupValue[]): Markup {
  const parts = template.map((part, index) => `${part}${markupOf(values.at(index) ?? '')}`);
  return new Markup(parts.slice(0, -1).join('') + (template.at(-1) ?? ''));
}

function markupOf(value: MarkupValue): string {
  if (value instanceof Markup) {
    return value.text;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value)
      .replaceAll(INVISIBLE, ' ')
      .replaceAll(/[&<>"']/g, (char) => ENTITIES.get(char) ?? '');
  }
  return value.map(({ text }) => text).join('\n');
}
