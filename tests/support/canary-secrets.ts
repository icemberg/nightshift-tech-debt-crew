import { randomUUID } from 'node:crypto';

/** Matches any canary marker, whoever planted it. */
export const CANARY_PATTERN = /canary-[a-z]+-/i;

/**
 * A unique marker, `canary-<label>-<uuid>`. Built at runtime so no secret-looking literal sits in
 * source for secret scanners to flag.
 */
export function canaryMarker(label: string): string {
  return `canary-${label}-${randomUUID()}`;
}

export interface Canary {
  readonly variable: string;
  /** The unique part: what a scan looks for. */
  readonly marker: string;
  /** The value the variable is set to; it contains the marker. */
  readonly value: string;
}

export type CanaryEncoding = 'plain' | 'url' | 'json' | 'base64' | 'partial';

export interface CanaryLeak {
  readonly variable: string;
  /** The first form the canary was found in, in the order of CanaryEncoding. */
  readonly encoding: CanaryEncoding;
}

interface CanarySpec {
  readonly variable: string;
  readonly label: string;
  readonly valueFor: (marker: string) => string;
}

const asIs = (marker: string): string => marker;

const SPECS: readonly CanarySpec[] = [
  { variable: 'SONAR_TOKEN', label: 'sonar', valueFor: asIs },
  { variable: 'GITHUB_TOKEN', label: 'github', valueFor: asIs },
  { variable: 'OMEGA_STORE_KEY', label: 'omega', valueFor: asIs },
  {
    variable: 'DISCORD_WEBHOOK_URL',
    label: 'discord',
    valueFor: (marker) => `https://${marker}.example/hook`,
  },
  // The model provider's API key, as Omega's openai vendor reads it.
  { variable: 'OPENAI_API_KEY', label: 'model', valueFor: asIs },
];

/** Fake secrets with unique markers, and a scan that finds them in any output. */
export class CanarySecrets {
  public readonly canaries: readonly Canary[];

  private constructor(canaries: readonly Canary[]) {
    this.canaries = Object.freeze(canaries);
  }

  public static create(): CanarySecrets {
    return new CanarySecrets(
      SPECS.map((spec) => {
        const marker = canaryMarker(spec.label);
        return Object.freeze({ variable: spec.variable, marker, value: spec.valueFor(marker) });
      }),
    );
  }

  /** Every canary as an environment variable. */
  public env(): Record<string, string> {
    return Object.fromEntries(this.canaries.map((canary) => [canary.variable, canary.value]));
  }

  /** Each canary found in the text, as is, URL-encoded, JSON-escaped, in base64 or in part. */
  public leaksIn(text: string): readonly CanaryLeak[] {
    return this.canaries.flatMap((canary) => {
      const found = formsOf(canary).find(([, forms]) => forms.some((form) => text.includes(form)));
      return found === undefined ? [] : [{ variable: canary.variable, encoding: found[0] }];
    });
  }
}

function formsOf(canary: Canary): readonly (readonly [CanaryEncoding, readonly string[]])[] {
  return [
    ['plain', [canary.value]],
    ['url', [encodeURIComponent(canary.value)]],
    ['json', [JSON.stringify(canary.value).slice(1, -1), canary.value.replaceAll('/', '\\/')]],
    ['base64', base64Fragments(canary.marker)],
    ['partial', [canary.marker]],
  ];
}

/**
 * The part of the base64 encoding that the text alone decides, at each of the three byte offsets
 * it can start at inside a longer encoded string; standard and URL-safe alphabets.
 */
function base64Fragments(text: string): string[] {
  const bytes = Buffer.from(text, 'utf8');
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64');
    const start = Math.ceil((offset * 8) / 6);
    const end = Math.floor(((offset + bytes.length) * 8) / 6);
    const fragment = encoded.slice(start, end);
    return [fragment, fragment.replaceAll('+', '-').replaceAll('/', '_')];
  });
}
