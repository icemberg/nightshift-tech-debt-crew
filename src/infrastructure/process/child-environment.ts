/** Environment variables by name, as `process.env` holds them. */
export type Environment = Readonly<Record<string, string | undefined>>;

// Where gh, git and tirion keep their own stored sign-ins. Passing these is what lets the crew never
// hand a token to a child process.
const SIGN_IN_FOLDERS = [
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
];

const SYSTEM = [
  'PATH',
  'PATHEXT',
  'TEMP',
  'TMP',
  'TMPDIR',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'USER',
  'USERNAME',
  'LOGNAME',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
];

const JAVA_BUILD = ['JAVA_HOME', 'MAVEN_HOME', 'M2_HOME', 'MAVEN_OPTS', 'MAVEN_ARGS'];

/** The only variables a child process inherits (ARCHITECTURE.md §14). No token is on this list. */
export const INHERITED_VARIABLES: ReadonlySet<string> = new Set([
  ...SIGN_IN_FOLDERS,
  ...SYSTEM,
  ...JAVA_BUILD,
]);

/**
 * The environment of a child process: the allow-listed variables of the parent, then everything in
 * `extra`, which wins. Windows ignores the case of names (`Path`), so there they match without case
 * and the result never holds two spellings of one name.
 */
export function childEnvironment(
  parent: Environment,
  extra: Environment,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const canonical = (name: string): string => (platform === 'win32' ? name.toUpperCase() : name);
  const inherited = Object.entries(parent).filter(([name]) =>
    INHERITED_VARIABLES.has(canonical(name)),
  );
  const byName = new Map<string, readonly [string, string]>();
  for (const [name, value] of [...inherited, ...Object.entries(extra)]) {
    if (value !== undefined) {
      byName.set(canonical(name), [name, value]);
    }
  }
  return Object.fromEntries(byName.values());
}

/** The value of a variable whose spelling may differ in case, as `Path` does on Windows. */
export function environmentValue(env: Environment, name: string): string | undefined {
  return Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
}
