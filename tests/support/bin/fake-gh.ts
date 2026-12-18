import { runFakeCli } from './fake-cli.ts';

process.exitCode = runFakeCli('gh', process.argv.slice(2));
