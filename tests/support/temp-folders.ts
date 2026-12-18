import { makeTempDir, removeTree } from './harness-fs.ts';

/** Temp folders made during a test, all removed together in `afterEach`. */
export class TempFolders {
  readonly #folders: string[] = [];

  public create(prefix: string): string {
    const folder = makeTempDir(prefix);
    this.#folders.push(folder);
    return folder;
  }

  public removeAll(): void {
    for (const folder of this.#folders.splice(0)) {
      removeTree(folder);
    }
  }
}
