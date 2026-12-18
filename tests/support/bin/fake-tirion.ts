import { runFakeCli } from './fake-cli.ts';

process.exitCode = runFakeCli('tirion', process.argv.slice(2));
