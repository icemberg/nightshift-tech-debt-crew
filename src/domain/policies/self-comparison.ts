import { callArguments, callsIn, type Call } from './java-text.ts';

// An assertion that compares a value with itself always passes, or always fails, so it checks nothing.

const EQUALITY_ASSERTIONS: ReadonlySet<string> = new Set([
  'assertEquals',
  'assertSame',
  'assertNotEquals',
  'assertNotSame',
  'assertArrayEquals',
  'assertIterableEquals',
]);
const MATCHERS: ReadonlySet<string> = new Set(['is', 'equalTo', 'sameInstance']);
const FLUENT_EQUALITY = /^\s*\.\s*(?:isEqualTo|isSameAs)\s*\(/;

/** How many assertions of the line compare a value with itself. One that spans lines is not seen. */
export function selfComparisons(line: string): number {
  return callsIn(line).filter((call) => comparesWithItself(line, call)).length;
}

function comparesWithItself(line: string, call: Call): boolean {
  const args = callArguments(line, call.open)?.args ?? [];
  const [first, second, third] = args;
  if (EQUALITY_ASSERTIONS.has(call.name)) {
    return isSame(first, second) || (first?.startsWith('"') === true && isSame(second, third));
  }
  if (call.name === 'assertTrue' || call.name === 'assertFalse') {
    return first === String(call.name === 'assertTrue');
  }
  return call.name === 'assertThat' && assertsThatItself(line, call, args);
}

/** `assertThat(x).isEqualTo(x)`, or Hamcrest's `assertThat(x, is(x))`. */
function assertsThatItself(line: string, call: Call, args: readonly string[]): boolean {
  const [actual, matcher] = args;
  if (matcher !== undefined) {
    const inner = callsIn(matcher).at(0);
    const expected = inner === undefined ? undefined : callArguments(matcher, inner.open)?.args[0];
    return inner !== undefined && MATCHERS.has(inner.name) && isSame(actual, expected);
  }
  const close = callArguments(line, call.open)?.close ?? line.length;
  const rest = line.slice(close + 1);
  const fluent = FLUENT_EQUALITY.exec(rest);
  if (fluent === null) {
    return false;
  }
  const expected = callArguments(rest, fluent[0].length - 1)?.args[0];
  return isSame(actual, expected);
}

function isSame(left: string | undefined, right: string | undefined): boolean {
  const squash = (text: string): string => text.replaceAll(/\s/g, '');
  return left !== undefined && right !== undefined && left !== '' && squash(left) === squash(right);
}
