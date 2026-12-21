import { runFakeCli } from './fake-cli.ts';

process.exitCode = runFakeCli('docker', process.argv.slice(2));
