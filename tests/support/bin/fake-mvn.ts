import { runFakeCli } from './fake-cli.ts';

process.exitCode = runFakeCli('mvn', process.argv.slice(2));
