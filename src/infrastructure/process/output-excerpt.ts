const MAX_EXCERPT_CHARS = 500;

// The user name and password of a URL: `https://user:token@host` -> `https://***@host`.
const URL_CREDENTIALS = /:\/\/[^\s/]*@/g;

/**
 * The end of a tool's output, for an error message: short, on one line, and with the credentials of
 * any URL removed. It is still untrusted text.
 */
export function outputExcerpt(output: string): string {
  const line = output.replaceAll(URL_CREDENTIALS, '://***@').replaceAll(/\s+/g, ' ').trim();
  return line.length <= MAX_EXCERPT_CHARS ? line : `...${line.slice(-MAX_EXCERPT_CHARS)}`;
}
