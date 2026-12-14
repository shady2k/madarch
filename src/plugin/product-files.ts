/**
 * The product repository's own files as one read sees them (madarch-hsqs stage C): the fill's working tree while the
 * files producer reads the source, and the graph's stored text for every reader of the wiki. One interface, so a reader
 * of the manifest, the Markdown entities, the templates and the loop cannot tell which source stands behind it — except
 * that the graph's never touches the checkout.
 */
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { byCodePoint } from '../model/order.js';
import { withSpanSync } from '../obs/trace.js';

function withoutTrailingSlash(folder: string): string {
  let end = folder.length;
  while (end > 0 && folder[end - 1] === '/') end -= 1;
  return folder.slice(0, end);
}

/** How a read of the product repository's own files reads them. */
export interface ProductFileRead {
  /** Whether the source holds this path as a file. */
  has(path: string): boolean;
  /** The file's text; `undefined` when the source holds none (a binary file, or no content stored). */
  text(path: string): string | undefined;
  /** The file's size in bytes, when the source states it: the caps are read before a file is held. */
  size(path: string): number | null;
}

/** A source that can also list its files: the Markdown entities and the loop's folders are found by listing them. */
export interface ProductFileSource extends ProductFileRead {
  /** Fetches the text of these paths, once each: the graph's source reads the store, and the working tree needs nothing. */
  ensure(paths: readonly string[]): Promise<void>;
  /** The files directly in a folder, `/`-separated paths from the product root, in code point order. */
  filesIn(folder: string): string[];
  /** Every file below a folder, at any depth, in code point order. */
  filesBelow(folder: string): string[];
  /** Every path of the repository's tree, in code point order. */
  paths(): string[];
}

/**
 * The product folder's working tree as a source: the fill reads the source through this, and a test's fixture reads the
 * files it wrote. Never a reader of a page — that one reads the graph (`src/plugin/product-source.ts`).
 */
export function workingTreeFiles(productFolder: string): ProductFileSource {
  return {
    has: (path) => {
      try {
        return lstatSync(join(productFolder, path)).isFile();
      } catch {
        return false;
      }
    },
    text: (path) => {
      const file = join(productFolder, path);
      try {
        return withSpanSync('fs.read', { 'file.path': file }, (span) => {
          const held = readFileSync(file, 'utf8');
          span.setAttribute('file.bytes', Buffer.byteLength(held));
          return held;
        });
      } catch {
        return undefined;
      }
    },
    ensure: async () => undefined,
    size: (path) => {
      try {
        const stat = lstatSync(join(productFolder, path));
        return stat.isFile() ? stat.size : null;
      } catch {
        return null;
      }
    },
    filesIn: (folder) => {
      const directory = join(productFolder, folder);
      try {
        return withSpanSync('fs.readdir', { 'file.path': directory }, (span) => {
          const entries = readdirSync(directory, { withFileTypes: true });
          span.setAttribute('file.entries', entries.length);
          return entries
            .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
            .map((entry) => `${withoutTrailingSlash(folder)}/${entry.name}`)
            .sort();
        });
      } catch {
        return [];
      }
    },
    paths: () => {
      const found: string[] = [];
      const walk = (directory: string): void => {
        let entries;
        try {
          entries = readdirSync(directory, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = join(directory, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile()) found.push(relative(productFolder, full).split('\\').join('/'));
        }
      };
      withSpanSync('fs.readdir', { 'file.path': productFolder }, (span) => {
        walk(productFolder);
        span.setAttribute('file.entries', found.length);
      });
      return found.sort();
    },
    filesBelow: (folder) => {
      const root = join(productFolder, folder);
      // A folder that is a link is somebody else's tree, wherever it points: nothing below it is this product's file.
      try {
        if (lstatSync(root).isSymbolicLink()) return [];
      } catch {
        return [];
      }
      const found: string[] = [];
      const walk = (directory: string): void => {
        let entries;
        try {
          entries = readdirSync(directory, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of [...entries].sort((left, right) => byCodePoint(left.name, right.name))) {
          if (entry.isSymbolicLink()) continue;
          const full = join(directory, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile()) found.push(relative(productFolder, full).split('\\').join('/'));
        }
      };
      withSpanSync('fs.readdir', { 'file.path': root }, (span) => {
        walk(root);
        span.setAttribute('file.entries', found.length);
      });
      return found.sort();
    },
  };
}
