import { modelKeyStatuses } from '../config/models.ts';
import { InvalidConfigError, loadConfig, type Config, type TestSandbox } from '../config/schema.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import {
  runChecks,
  type CheckResult,
  type SetupCheck,
} from '../infrastructure/setup/setup-check.ts';
import type { Platform } from './container.ts';
import { columns, NO_SANDBOX_WARNING, type CommandOutput } from './output.ts';
import { SETTINGS_CHECK_NAMES, settingsChecks, toolChecks } from './setup-checks.ts';

type Row = readonly [status: 'OK' | 'FAIL' | 'WARN' | 'SKIP', name: string, detail: string];

const NO_SANDBOX: Row = ['WARN', 'test sandbox', NO_SANDBOX_WARNING];

/**
 * Checks what a night needs, one line each; any FAIL gives exit code 1. With invalid settings it still
 * checks the tools, so one run shows as much as it can.
 */
export async function doctor(env: Environment, platform: Platform): Promise<CommandOutput> {
  const settings = settingsOrProblems(env);
  const modelKeys = modelKeyRows(env);
  // Read by itself, so it also counts when another setting is wrong.
  const sandbox: TestSandbox = env.TEST_SANDBOX?.trim() === 'local' ? 'local' : 'docker';
  const rows =
    settings instanceof InvalidConfigError
      ? await withInvalidSettings(settings, modelKeys, toolChecks(platform, sandbox))
      : await withSettings(settings, modelKeys, platform);
  return {
    lines: columns([...rows, ...(sandbox === 'local' ? [NO_SANDBOX] : [])]),
    exitCode: rows.some(([status]) => status === 'FAIL') ? 1 : 0,
  };
}

function settingsOrProblems(env: Environment): Config | InvalidConfigError {
  try {
    return loadConfig(env);
  } catch (error) {
    if (error instanceof InvalidConfigError) {
      return error;
    }
    throw error;
  }
}

/** One row per API key the agents need, never with its value. */
function modelKeyRows(env: Environment): readonly Row[] {
  return modelKeyStatuses(env).map(({ variable, present }): Row =>
    present ? ['OK', variable, 'present'] : ['FAIL', variable, 'missing'],
  );
}

async function withSettings(
  config: Config,
  modelKeys: readonly Row[],
  platform: Platform,
): Promise<readonly Row[]> {
  const tools = toolChecks(platform, config.TEST_SANDBOX, config.MAVEN_REPO_LOCAL);
  const checked = await rowsOf([...tools, ...settingsChecks(config, platform)]);
  return [['OK', 'settings', 'all valid'], ...modelKeys, ...checked];
}

async function withInvalidSettings(
  { problems }: InvalidConfigError,
  modelKeys: readonly Row[],
  tools: readonly SetupCheck[],
): Promise<readonly Row[]> {
  // A missing key is also a problem of the settings; its own row says enough.
  const shown = new Set(modelKeys.map(([, name]) => name));
  const failed = [...problems]
    .filter(([name]) => !shown.has(name))
    .map(([name, reasons]): Row => ['FAIL', name, reasons.join('; ')]);
  const skipped = SETTINGS_CHECK_NAMES.map((name): Row => ['SKIP', name, 'needs valid settings']);
  return [...failed, ...modelKeys, ...(await rowsOf(tools)), ...skipped];
}

async function rowsOf(checks: readonly SetupCheck[]): Promise<readonly Row[]> {
  const results = await runChecks(checks);
  return results.map((result): Row => [statusOf(result), result.name, result.detail]);
}

function statusOf({ ok, warn }: CheckResult): Row[0] {
  if (!ok) {
    return 'FAIL';
  }
  return warn === true ? 'WARN' : 'OK';
}
