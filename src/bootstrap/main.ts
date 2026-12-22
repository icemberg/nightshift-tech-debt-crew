import { runCli } from './cli.ts';
import { createPlatform } from './container.ts';
import { listenForSignals } from './shut-down.ts';

const platform = createPlatform(process.env);
listenForSignals(platform.shutDown);

const print = (line: string): void => {
  console.log(line);
};
const { text, exitCode } = await runCli(process.argv.slice(2), process.env, platform, print);
print(text);
process.exitCode = exitCode;
