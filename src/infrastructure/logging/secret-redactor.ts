/** What stands in a log where a secret was. */
export const REDACTED = '[redacted]';

// Tokens recognised by their shape, for secrets the crew was never given (a tool may print its own).
const TOKEN_SHAPES: readonly RegExp[] = [
  /\bgh[a-z]_\w{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bsq[a-z]_\w{20,}/g,
  /\bsk-[\w-]{20,}/g,
  /\bbearer\s+[\w.~+/=-]{8,}/gi,
  /https:\/\/[\w.]*discord(?:app)?\.com\/api\/[\w/-]+/gi,
];

// A shorter piece of a URL or of base64 could be ordinary text.
const MIN_PART_CHARS = 8;

/**
 * Replaces secrets in text: the exact values it is given, also URL-encoded, JSON-escaped or inside
 * base64, and anything with the shape of a well-known token.
 */
export class SecretRedactor {
  readonly #forms: readonly string[];

  public constructor(secrets: readonly string[]) {
    const forms = secrets
      .filter((secret) => secret !== '')
      .flatMap((secret) => [secret, ...urlParts(secret)])
      .flatMap(encodedForms);
    // Longest first, so a form inside another never leaves the rest of the longer one behind.
    this.#forms = [...new Set(forms)].sort((left, right) => right.length - left.length);
  }

  public redact(text: string): string {
    const known = this.#forms.reduce((current, form) => current.replaceAll(form, REDACTED), text);
    return TOKEN_SHAPES.reduce((current, shape) => current.replace(shape, REDACTED), known);
  }
}

/** The host and path pieces of a secret URL: errors often name only one of them. */
function urlParts(secret: string): readonly string[] {
  if (!URL.canParse(secret)) {
    return [];
  }
  const { host, pathname } = new URL(secret);
  return [host, ...pathname.split('/')].filter((part) => part.length >= MIN_PART_CHARS);
}

function encodedForms(secret: string): readonly string[] {
  const url = encodeURIComponent(secret);
  const json = JSON.stringify(secret).slice(1, -1);
  return [
    secret,
    url,
    url.replace(/%[\dA-F]{2}/g, (code) => code.toLowerCase()),
    json,
    json.replaceAll('/', '\\/'),
    ...base64Forms(secret),
  ];
}

/**
 * The characters of a base64 text that the secret alone decides, for each of the three byte offsets
 * it can start at inside a longer encoded text; in the standard and the URL-safe alphabet.
 */
function base64Forms(secret: string): readonly string[] {
  const bytes = Buffer.from(secret, 'utf8');
  return [0, 1, 2]
    .map((offset) => {
      const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64');
      const start = Math.ceil((offset * 8) / 6);
      return encoded.slice(start, Math.floor(((offset + bytes.length) * 8) / 6));
    })
    .filter((form) => form.length >= MIN_PART_CHARS)
    .flatMap((form) => [form, form.replaceAll('+', '-').replaceAll('/', '_')]);
}
