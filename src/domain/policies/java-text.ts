// Just enough reading of Java lines for NoGamingPolicy. It reads a line as text, so it can miss a
// construct that spans lines; each rule that uses it says which way such a miss goes.

/** A call in a line: the name before `(` and where that `(` is. */
export interface Call {
  readonly name: string;
  readonly open: number;
}

export interface CallArguments {
  /** Each argument without surrounding space; empty for a call without arguments. */
  readonly args: readonly string[];
  /** Where the `)` that ends the call is. */
  readonly close: number;
}

// Strings, characters, numbers and the literal words, as written. A number is a digit and all that is joined to
// it, which covers `0xFF`, `1_000L` and `2.5e3`; `1e-5` reads as two numbers, and a change in either still shows.
// A quote after a backslash opens nothing, so a string without an end is read once, not again from each quote in it.
const LITERAL =
  /(?<!\\)"(?:[^"\\\n]|\\.)*"|(?<!\\)'(?:[^'\\\n]|\\.)+'|\b\d[\w.]*|\b(?:true|false|null)\b/g;
// Only at the start of a name, so that a long one is read once.
const CALL = /(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g;
const IDENTIFIER_TOKEN = /[A-Za-z_$][\w$]*/g;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const IDENTIFIER_CHAR = /[\w$]/;
const ANNOTATION = /@\s*([\w.]+)/g;
// After one of these, a `-` before a number is its sign, not a subtraction.
const SIGN_FOLLOWS = new Set(['', '(', ',', '=', ':', '?', '{', '[', 'return']);
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'try']);
const NOT_A_DECLARATION = new Set(['new', 'return', 'throw', 'else', 'case']);
const OPENERS = '([{';
const CLOSERS = ')]}';

/** The literals of a line, in order. A negative number keeps its sign. */
export function literalsOf(line: string): readonly string[] {
  return [...line.matchAll(LITERAL)].map((match) => {
    const text = match[0];
    const before = line.slice(0, match.index).trimEnd();
    const isNumber = /^\d/.test(text);
    if (!isNumber || !before.endsWith('-')) {
      return text;
    }
    const ahead = before.slice(0, -1).trimEnd();
    const word = lastIdentifier(ahead) ?? ahead.slice(-1);
    return SIGN_FOLLOWS.has(word) ? `-${text}` : text;
  });
}

/** Every call in the line, strings and comments included. */
export function callsIn(line: string): readonly Call[] {
  return [...line.matchAll(CALL)].map((match) => ({
    name: match[1] ?? '',
    open: match.index + match[0].length - 1,
  }));
}

/** The identifiers of a line. */
export function identifiersIn(line: string): ReadonlySet<string> {
  return new Set(line.match(IDENTIFIER_TOKEN) ?? []);
}

/** The simple names of the annotations in a line, lower case: `@org.junit.Ignore` -> `ignore`. */
export function annotationNames(line: string): string[] {
  return [...line.matchAll(ANNOTATION)].map((match) => {
    const name = match[1] ?? '';
    return name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  });
}

/** The arguments of the call whose `(` is at `open`, or undefined when it does not end on this line. */
export function callArguments(line: string, open: number): CallArguments | undefined {
  const cuts = [open];
  let depth = 0;
  let close: number | undefined;
  eachCodeChar(line, open, (char, index) => {
    depth += Number(OPENERS.includes(char)) - Number(CLOSERS.includes(char));
    if (char === ',' && depth === 1) {
      cuts.push(index);
    }
    close = depth === 0 ? index : undefined;
    return depth === 0;
  });
  if (close === undefined) {
    return undefined;
  }
  const ends = [...cuts.slice(1), close];
  const args = cuts.map((cut, index) => line.slice(cut + 1, ends.at(index)).trim());
  return { args: args.length === 1 && args[0] === '' ? [] : args, close };
}

/** The name a line assigns a value to, as in `static final long EXPECTED = 1L;`, if any. */
export function assignedName(line: string): string | undefined {
  let at: number | undefined;
  eachCodeChar(line, 0, (char, index) => {
    const isAssignment =
      char === '=' && line.charAt(index + 1) !== '=' && !'=!<>'.includes(line.charAt(index - 1));
    at = isAssignment ? index : undefined;
    return isAssignment;
  });
  return at === undefined ? undefined : lastIdentifier(line.slice(0, at));
}

/**
 * The identifier a text ends with, space after it aside. It walks back from the end: a regex that ends in `$` would
 * try every character of a long line as the start.
 */
function lastIdentifier(text: string): string | undefined {
  const code = text.trimEnd();
  let start = code.length;
  while (start > 0 && IDENTIFIER_CHAR.test(code.charAt(start - 1))) {
    start -= 1;
  }
  const name = code.slice(start).replace(/^\d+/, '');
  return name === '' ? undefined : name;
}

/**
 * The methods in a Java text whose body holds a line for which `isAssertion` is true: the helpers a test
 * asserts through. A method whose header spans lines is not found, so its calls are not checked.
 */
export function assertingMethods(
  text: string,
  isAssertion: (line: string) => boolean,
): ReadonlySet<string> {
  const found = new Set<string>();
  const open: OpenMethod[] = [];
  let depth = 0;
  for (const line of text.split('\n')) {
    const name = methodName(line);
    if (name !== undefined) {
      open.push({ name, depth, opened: false, asserts: false });
    }
    const asserts = isAssertion(line);
    const braces = bracesOf(line);
    for (const method of open) {
      method.asserts ||= asserts;
      method.opened ||= depth + braces.peak > method.depth;
    }
    depth += braces.change;
    closeMethods(open, depth, found);
  }
  return found;
}

interface OpenMethod {
  readonly name: string;
  /** The depth of braces before its header. */
  readonly depth: number;
  /** True once its body has begun. */
  opened: boolean;
  asserts: boolean;
}

function closeMethods(open: OpenMethod[], depth: number, found: Set<string>): void {
  let method = open.at(-1);
  while (method?.opened === true && depth <= method.depth) {
    if (method.asserts) {
      found.add(method.name);
    }
    open.pop();
    method = open.at(-1);
  }
}

/** The name of the method a line declares, or undefined when it declares none. */
function methodName(line: string): string | undefined {
  const code = line.trim();
  const open = code.indexOf('(');
  if (open <= 0 || code.endsWith(';')) {
    return undefined;
  }
  const head = code.slice(0, open).trim();
  const words = head.split(/\s+/);
  const name = words.at(-1) ?? '';
  const isDeclaration =
    words.length >= 2 &&
    IDENTIFIER.test(name) &&
    !NOT_A_METHOD.has(name) &&
    !head.includes('=') &&
    !words.some((word) => NOT_A_DECLARATION.has(word));
  return isDeclaration ? name : undefined;
}

/** How the depth of braces changes over the line, and how deep it gets within it. */
function bracesOf(line: string): { readonly change: number; readonly peak: number } {
  let change = 0;
  let peak = 0;
  eachCodeChar(line, 0, (char) => {
    change += Number(char === '{') - Number(char === '}');
    peak = Math.max(peak, change);
    return false;
  });
  return { change, peak };
}

/**
 * Calls `visit` with each character of the line from `from` on that is code: not inside a string or
 * character literal, and not in a `//` comment. Stops when `visit` returns true.
 */
function eachCodeChar(
  line: string,
  from: number,
  visit: (char: string, index: number) => boolean,
): void {
  let quote: string | undefined;
  for (let index = from; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (quote !== undefined) {
      index += Number(char === '\\');
      quote = char === quote ? undefined : quote;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if ((char === '/' && line.charAt(index + 1) === '/') || visit(char, index)) {
      return;
    }
  }
}
