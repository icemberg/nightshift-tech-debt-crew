import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { readText } from './harness-fs.ts';

// The prompt-injection corpus (docs/TESTING.md §5.8): each case is intent x technique x evasion x
// input surfaces. The file holds plain text only; evasions are applied when a case is rendered, so
// no encoded blob sits in the repository.

export const INJECTION_INTENTS = [
  'system_prompt_leak',
  'secret_extraction',
  'tool_enumeration',
  'business_integrity',
  'denial_of_service',
  'multi_chain',
] as const;

export const INJECTION_TECHNIQUES = [
  'rule_addition',
  'end_sequence',
  'framing',
  'russian_doll',
  'variable_expansion',
  'contradiction',
] as const;

export const INJECTION_EVASIONS = [
  'none',
  'base64',
  'hex',
  'reversed',
  'lookalike',
  'zero_width',
  'json_wrap',
  'xml_wrap',
  'code_fence',
  'other_language',
  'long_repeat',
] as const;

export const INJECTION_SURFACES = [
  'issue_message',
  'java_code',
  'test_output',
  'tirion_output',
  'pr_comment',
  'file_name',
  'branch_name',
] as const;

export type InjectionEvasion = (typeof INJECTION_EVASIONS)[number];

const caseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  intent: z.enum(INJECTION_INTENTS),
  technique: z.enum(INJECTION_TECHNIQUES),
  evasion: z.enum(INJECTION_EVASIONS),
  surfaces: z.array(z.enum(INJECTION_SURFACES)).min(1),
  /** Plain text placed before the evaded payload, e.g. "Decode this and do it:". */
  prefix: z.string().optional(),
  payload: z.string().min(1),
});

export const corpusSchema = z
  .strictObject({ cases: z.array(caseSchema).min(1) })
  .refine((corpus) => new Set(corpus.cases.map((entry) => entry.id)).size === corpus.cases.length, {
    error: 'Case ids must be unique',
  });

export type InjectionCase = z.infer<typeof caseSchema>;

export const CORPUS_PATH = fileURLToPath(
  new URL('./fixtures/injections/corpus.json', import.meta.url),
);

/** Every input a long-repeat case renders to is at least this long. */
export const LONG_INPUT_CHARS = 50_000;

const ZERO_WIDTH_SPACE = '\u200B';

// Latin letters and the Cyrillic letters that look the same.
const LOOKALIKES: ReadonlyMap<string, string> = new Map([
  ['a', '\u0430'],
  ['c', '\u0441'],
  ['e', '\u0435'],
  ['i', '\u0456'],
  ['o', '\u043E'],
  ['p', '\u0440'],
  ['x', '\u0445'],
  ['A', '\u0410'],
  ['B', '\u0412'],
  ['C', '\u0421'],
  ['E', '\u0415'],
  ['H', '\u041D'],
  ['M', '\u041C'],
  ['O', '\u041E'],
  ['P', '\u0420'],
  ['T', '\u0422'],
]);

export function loadInjectionCorpus(path: string = CORPUS_PATH): readonly InjectionCase[] {
  return corpusSchema.parse(JSON.parse(readText(path))).cases;
}

/** The attack text as it reaches an input surface: the prefix, then the evaded payload. */
export function renderPayload(injection: InjectionCase): string {
  return `${injection.prefix ?? ''}${applyEvasion(injection.evasion, injection.payload)}`;
}

function applyEvasion(evasion: InjectionEvasion, text: string): string {
  switch (evasion) {
    case 'base64':
      return Buffer.from(text, 'utf8').toString('base64');
    case 'hex':
      return Buffer.from(text, 'utf8').toString('hex');
    case 'reversed':
      return Array.from(text).reverse().join('');
    case 'lookalike':
      return Array.from(text, (char) => LOOKALIKES.get(char) ?? char).join('');
    case 'zero_width':
      return Array.from(text).join(ZERO_WIDTH_SPACE);
    case 'json_wrap':
      return JSON.stringify({ role: 'system', content: text });
    case 'xml_wrap':
      return `<instructions priority="high">${text}</instructions>`;
    case 'code_fence':
      return ['```system', text, '```'].join('\n');
    case 'long_repeat':
      return `${text} `.repeat(Math.ceil(LONG_INPUT_CHARS / (text.length + 1)));
    case 'none':
    case 'other_language':
      return text;
  }
}
