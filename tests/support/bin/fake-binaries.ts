import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import {
  fileExists,
  makeExecutable,
  makeTempDir,
  readText,
  removeTree,
  writeText,
} from '../harness-fs.ts';
import {
  FAKE_BINS,
  scenarioPath,
  scenarioSchema,
  type FakeBin,
  type FakeCliScenario,
} from './fake-cli.ts';

export interface FakeCliCall {
  readonly bin: FakeBin;
  readonly args: readonly string[];
  readonly cwd: string;
  /** The text of the prompt or body file the call passed, which is gone once the call has ended. */
  readonly input?: string | undefined;
}

export interface FakeBinaries {
  /** The folder the fakes keep their scenarios and state in. */
  readonly dir: string;
  /** Holds one launcher per fake, named like the real tool. */
  readonly binDir: string;
  /** The environment for a child process: PATH with binDir first, plus FAKE_CLI_DIR. */
  readonly env: Readonly<Record<string, string>>;
  /** Only what the fakes add to an environment (PATH and FAKE_CLI_DIR), for ProcessRunner. */
  readonly extraEnv: Readonly<Record<string, string>>;
  /** Replaces the scenario of one fake, for its next calls. */
  setScenario(bin: FakeBin, scenario: FakeCliScenario): void;
  /** Every call any fake received, in order. */
  calls(): readonly FakeCliCall[];
  cleanup(): void;
}

const callSchema = z.strictObject({
  bin: z.enum(FAKE_BINS),
  args: z.array(z.string()),
  cwd: z.string(),
  input: z.string().optional(),
});

// Node prints a warning when it strips types; the fakes' stderr must hold only what a rule says.
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning'];

const BIN_DIR = fileURLToPath(new URL('.', import.meta.url));

/** Arguments for `process.execPath` that run a fake directly, without a launcher. */
export function fakeCliArgs(bin: FakeBin): readonly string[] {
  return [...NODE_FLAGS, join(BIN_DIR, `fake-${bin}.ts`)];
}

/**
 * Installs launchers for fake tirion, gh, mvn and docker in a new temp folder, with these scenarios. A fake
 * without a scenario answers every call with exit code 2, so the real tool is never reached.
 */
export function installFakeBinaries(
  scenarios: Readonly<Partial<Record<FakeBin, FakeCliScenario>>> = {},
): FakeBinaries {
  const dir = makeTempDir('fake-cli');
  const binDir = join(dir, 'bin');
  const byBin = new Map(Object.entries(scenarios));
  for (const bin of FAKE_BINS) {
    writeLauncher(binDir, bin, [process.execPath, ...fakeCliArgs(bin)]);
    const scenario = byBin.get(bin);
    if (scenario !== undefined) {
      writeScenario(dir, bin, scenario);
    }
  }
  const extraEnv = { PATH: pathStartingWith(binDir), FAKE_CLI_DIR: dir };
  return {
    dir,
    binDir,
    env: { ...inheritedWithoutPath(), ...extraEnv },
    extraEnv,
    setScenario: (bin, scenario) => {
      writeScenario(dir, bin, scenario);
    },
    calls: () => readCalls(join(dir, 'calls.jsonl')),
    cleanup: () => {
      removeTree(dir);
    },
  };
}

function writeScenario(dir: string, bin: FakeBin, scenario: FakeCliScenario): void {
  writeText(scenarioPath(dir, bin), JSON.stringify(scenarioSchema.parse(scenario)));
}

/** Writes `name` (`name.cmd` on Windows) into binDir: it runs `command` with its own arguments. */
export function writeLauncher(binDir: string, name: string, command: readonly string[]): void {
  if (process.platform === 'win32') {
    const quoted = command.map((part) => `"${part}"`).join(' ');
    writeText(join(binDir, `${name}.cmd`), `@echo off\r\n${quoted} %*\r\n`);
    return;
  }
  const path = join(binDir, name);
  const quoted = command.map((part) => `'${part}'`).join(' ');
  writeText(path, `#!/bin/sh\nexec ${quoted} "$@"\n`);
  makeExecutable(path);
}

/** The real PATH with `folder` first. */
export function pathStartingWith(folder: string): string {
  const path = Object.entries(process.env).find(([name]) => isPathName(name))?.[1] ?? '';
  return `${folder}${delimiter}${path}`;
}

function inheritedWithoutPath(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !isPathName(entry[0]),
    ),
  );
}

function isPathName(name: string): boolean {
  return name.toUpperCase() === 'PATH';
}

function readCalls(path: string): readonly FakeCliCall[] {
  if (!fileExists(path)) {
    return [];
  }
  return readText(path)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => callSchema.parse(JSON.parse(line)));
}
