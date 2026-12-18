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
}

export interface FakeBinaries {
  /** Holds one launcher per fake, named like the real tool. */
  readonly binDir: string;
  /** The environment for a child process: PATH with binDir first, plus FAKE_CLI_DIR. */
  readonly env: Readonly<Record<string, string>>;
  /** Every call any fake received, in order. */
  calls(): readonly FakeCliCall[];
  cleanup(): void;
}

const callSchema = z.strictObject({
  bin: z.enum(FAKE_BINS),
  args: z.array(z.string()),
  cwd: z.string(),
});

// Node prints a warning when it strips types; the fakes' stderr must hold only what a rule says.
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning'];

const BIN_DIR = fileURLToPath(new URL('.', import.meta.url));

/** Arguments for `process.execPath` that run a fake directly, without a launcher. */
export function fakeCliArgs(bin: FakeBin): readonly string[] {
  return [...NODE_FLAGS, join(BIN_DIR, `fake-${bin}.ts`)];
}

/**
 * Installs launchers for fake tirion, gh and mvn in a new temp folder, with these scenarios. A fake
 * without a scenario answers every call with exit code 2, so the real tool is never reached.
 */
export function installFakeBinaries(
  scenarios: Readonly<Partial<Record<FakeBin, FakeCliScenario>>> = {},
): FakeBinaries {
  const dir = makeTempDir('fake-cli');
  const binDir = join(dir, 'bin');
  const byBin = new Map(Object.entries(scenarios));
  for (const bin of FAKE_BINS) {
    writeLauncher(binDir, bin);
    const scenario = byBin.get(bin);
    if (scenario !== undefined) {
      writeText(scenarioPath(dir, bin), JSON.stringify(scenarioSchema.parse(scenario)));
    }
  }
  return {
    binDir,
    env: environmentWith(binDir, dir),
    calls: () => readCalls(join(dir, 'calls.jsonl')),
    cleanup: () => {
      removeTree(dir);
    },
  };
}

function writeLauncher(binDir: string, bin: FakeBin): void {
  const command = [process.execPath, ...fakeCliArgs(bin)];
  if (process.platform === 'win32') {
    const quoted = command.map((part) => `"${part}"`).join(' ');
    writeText(join(binDir, `${bin}.cmd`), `@echo off\r\n${quoted} %*\r\n`);
    return;
  }
  const path = join(binDir, bin);
  const quoted = command.map((part) => `'${part}'`).join(' ');
  writeText(path, `#!/bin/sh\nexec ${quoted} "$@"\n`);
  makeExecutable(path);
}

function environmentWith(binDir: string, dir: string): Record<string, string> {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  const isPath = ([key]: [string, string]): boolean => key.toUpperCase() === 'PATH';
  const path = inherited.find(isPath)?.[1] ?? '';
  return {
    ...Object.fromEntries(inherited.filter((entry) => !isPath(entry))),
    PATH: `${binDir}${delimiter}${path}`,
    FAKE_CLI_DIR: dir,
  };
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
