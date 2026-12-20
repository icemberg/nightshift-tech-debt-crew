import { runCli } from './cli.ts';
import { createPlatform } from './container.ts';

/** The signals that stop the crew, with the exit code a shell gives each of them. */
const STOP_SIGNALS = [
  ['SIGINT', 130],
  ['SIGTERM', 143],
] as const;

const platform = createPlatform(process.env);

// Tools run in process groups of their own, so Ctrl+C would end only this process and leave them behind.
for (const [signal, stoppedExitCode] of STOP_SIGNALS) {
  process.on(signal, () => {
    void platform.runner.stopAll(signal).then(() => {
      process.exit(stoppedExitCode);
    });
  });
}

const print = (line: string): void => {
  console.log(line);
};
const { text, exitCode } = await runCli(process.argv.slice(2), process.env, platform, print);
print(text);
process.exitCode = exitCode;
