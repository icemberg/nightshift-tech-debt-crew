import { runCli } from '../../src/bootstrap/cli.ts';
import { listenForSignals } from '../../src/bootstrap/shut-down.ts';
import { testPlatform } from './test-platform.ts';

// A night in a process of its own, which a test can kill. Like src/bootstrap/main.ts, but on fake tools, a
// stub SonarQube and a scripted model, whose addresses the parent gives in NS_TEST_* variables.

const {
  PATH = '',
  FAKE_CLI_DIR = '',
  NS_TEST_SONAR_URL = '',
  NS_TEST_MODEL_URL = '',
} = process.env;

const platform = testPlatform({
  env: process.env,
  extraEnv: { PATH, FAKE_CLI_DIR },
  sonarUrl: NS_TEST_SONAR_URL,
  modelUrl: NS_TEST_MODEL_URL,
  exit: (code) => {
    process.exit(code);
  },
});
listenForSignals(platform.shutDown);
const { text, exitCode } = await runCli(process.argv.slice(2), process.env, platform);
process.stdout.write(`${text}\n`);
process.exitCode = exitCode;
