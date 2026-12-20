import { isAbsolute } from 'node:path';

import { z } from 'zod';

import { apiKeyVariableOf, MODEL_API_KEYS, parseModelPrice, type ModelPrice } from './models.ts';
import { isPlainDecimal, WHOLE_NUMBER } from './plain-number.ts';

// The kinds of value a setting can hold. Every message names what is expected and none repeats the
// value that was given, so secrets never leak.

type Field<Output> = z.ZodType<Output, string>;

const POSITIVE = z.number().positive('must be greater than 0');
const VENDORS = Object.keys(MODEL_API_KEYS).join(', ');
const MODEL_PRICE_MESSAGE =
  'must list vendor:model=input/output, in US dollars per million tokens, both above 0';

export function text(): z.ZodString {
  return z.string({ error: 'is required' });
}

export function absolutePath(): Field<string> {
  return text().refine(isAbsolute, 'must be an absolute path');
}

export function positiveWholeNumber(): Field<number> {
  return text().regex(WHOLE_NUMBER, 'must be a whole number').transform(Number).pipe(POSITIVE);
}

export function wholeNumberAtLeast(minimum: number): Field<number> {
  return text()
    .regex(WHOLE_NUMBER, 'must be a whole number')
    .transform(Number)
    .pipe(z.number().min(minimum, `must be at least ${String(minimum)}`));
}

export function positiveNumber(): Field<number> {
  return text().refine(isPlainDecimal, 'must be a number').transform(Number).pipe(POSITIVE);
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function list(): Field<string[]> {
  return text().transform(splitList);
}

export function modelId(): Field<string> {
  const message = `must be vendor:model, with one of the vendors ${VENDORS}`;
  return text().refine((value) => apiKeyVariableOf(value) !== undefined, message);
}

export function modelPrices(): Field<ModelPrice[]> {
  return list().transform((items, context) => {
    const prices = items.flatMap((item) => parseModelPrice(item) ?? []);
    if (prices.length < items.length || items.length === 0) {
      context.addIssue({ code: 'custom', message: MODEL_PRICE_MESSAGE });
    }
    if (new Set(prices.map(({ model }) => model)).size < prices.length) {
      context.addIssue({ code: 'custom', message: 'must list each model once' });
    }
    return prices;
  });
}
