import type {
  CommandRunner,
  ProcessRequest,
  ProcessResult,
} from '../../src/infrastructure/process/process-runner.ts';

/** A CommandRunner that starts nothing: it records each request and gives the next result. */
export class ScriptedRunner implements CommandRunner {
  readonly requests: ProcessRequest[] = [];
  readonly #results: Partial<ProcessResult>[];

  public constructor(...results: Partial<ProcessResult>[]) {
    this.#results = results;
  }

  public run(request: ProcessRequest): Promise<ProcessResult> {
    this.requests.push(request);
    const result = this.#results.shift();
    if (result === undefined) {
      return Promise.reject(new Error(`No result scripted for ${request.command}`));
    }
    const base = {
      status: 'EXITED',
      exitCode: 0,
      stdout: '',
      stderr: '',
      truncated: false,
    } as const;
    return Promise.resolve({ ...base, ...result });
  }
}
