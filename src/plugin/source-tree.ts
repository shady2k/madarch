import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { closureHashOf } from './closure.js';

export function sourceTreeDigest(files: readonly { path: string; content: string | Uint8Array }[]): string {
  return closureHashOf(files.map(({ path, content }) => ({
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
  })));
}

/** The files installed by init. Dependencies restored outside the product are absent here. */
export function readSourceTree(folder: string): { path: string; content: Buffer }[] {
  const files: { path: string; content: Buffer }[] = [];
  function walk(path: string): void {
    const absolute = join(folder, path);
    if (!lstatSync(absolute).isDirectory()) throw new Error(`${absolute}:1: expected an unlinked directory`);
    const entries = readdirSync(absolute, { withFileTypes: true });
    if (entries.length === 0) throw new Error(`${absolute}:1: unexpected empty directory`);
    for (const entry of entries) {
      const relative = path === '' ? entry.name : `${path}/${entry.name}`;
      if (entry.isDirectory()) walk(relative);
      else if (entry.isFile()) files.push({ path: relative, content: readFileSync(join(folder, relative)) });
      else throw new Error(`${join(folder, relative)}:1: expected a regular file or unlinked directory`);
    }
  }
  walk('');
  return files;
}
