import { join } from 'node:path';

import { describe } from 'vitest';

import { JsonlRunLog } from '../../src/infrastructure/logging/jsonl-run-log.ts';
import { FileTaskLedger } from '../../src/infrastructure/persistence/file-task-ledger.ts';
import { FixedClock } from '../support/fakes/fixed-clock.ts';
import { makeTempDir, removeTree } from '../support/harness-fs.ts';
import { runLogContract } from './suites/run-log-contract.ts';
import { taskLedgerContract } from './suites/task-ledger-contract.ts';

// The real adapters against the same suites as the in-memory fakes (fakes.contract.test.ts).

/** A new temp folder for one subject, and its cleanup. */
function tempFolder(): { path: string; cleanup: () => Promise<void> } {
  const path = makeTempDir('contract');
  return {
    path,
    cleanup: () => {
      removeTree(path);
      return Promise.resolve();
    },
  };
}

describe('port contracts against the real adapters', () => {
  taskLedgerContract('FileTaskLedger', () => {
    const folder = tempFolder();
    const port = new FileTaskLedger(join(folder.path, 'ledger.json'), new FixedClock());
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });

  runLogContract('JsonlRunLog', (clock) => {
    const folder = tempFolder();
    const port = new JsonlRunLog({ path: join(folder.path, 'events.jsonl'), clock, secrets: [] });
    return Promise.resolve({ port, driver: undefined, cleanup: folder.cleanup });
  });
});
