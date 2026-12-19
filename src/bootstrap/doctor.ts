import { InvalidConfigError, loadConfig, type Config } from '../config/schema.ts';
import type { Environment } from '../infrastructure/process/child-environment.ts';
import { runChecks, type SetupCheck } from '../infrastructure/setup/setup-check.ts';
import { SETTINGS_CHECK_NAMES, settingsChecks, toolChecks, type Platform } from './container.ts';
import { columns, type CommandOutput } from './output.ts';

type Row = readonly [status: 'OK' | 'FAIL' | 'WARN' | 'SKIP', name: string, detail: string];

const NO_SANDBOX: Row = [
  'WARN',
  'test sandbox',
  "the target's tests run directly on this machine, with your rights (BUILD_PLAN.md Step 4b)",
];

/**
 * Checks what a night needs, one line each; any FAIL gives exit code 1. With invalid settings it still
 * checks the tools, so one run shows as much as it can.
 */
export async function doctor(env: Environment, platform: Platform): Promise<CommandOutput> {
  const settings = settingsOrProblems(env);
  const rows =
    settings instanceof InvalidConfigError
      ? await withInvalidSettings(settings, platform)
      : await withSettings(settings, platform);
  return {
    lines: columns([...rows, NO_SANDBOX]),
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

async function withSettings(config: Config, platform: Platform): Promise<readonly Row[]> {
  const tools = toolChecks(platform, config.MAVEN_REPO_LOCAL);
  const checked = await rowsOf([...tools, ...settingsChecks(config, platform)]);
  return [['OK', 'settings', 'all valid'], ...checked];
}

async function withInvalidSettings(
  { problems }: InvalidConfigError,
  platform: Platform,
): Promise<readonly Row[]> {
  const failed = [...problems].map(([name, reasons]): Row => ['FAIL', name, reasons.join('; ')]);
  const skipped = SETTINGS_CHECK_NAMES.map((name): Row => ['SKIP', name, 'needs valid settings']);
  return [...failed, ...(await rowsOf(toolChecks(platform))), ...skipped];
}

async function rowsOf(checks: readonly SetupCheck[]): Promise<readonly Row[]> {
  const results = await runChecks(checks);
  return results.map(({ name, ok, detail }): Row => [ok ? 'OK' : 'FAIL', name, detail]);
}
