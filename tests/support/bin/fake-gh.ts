import { runFakeCli } from './fake-cli.ts';
import { answerAsGitHub } from './fake-github.ts';

process.exitCode = runFakeCli('gh', process.argv.slice(2), answerAsGitHub);
