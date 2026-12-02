/** Working-tree manifest changes publish a new validated catalogue, never a fill. */
import { watch, type FSWatcher } from 'node:fs';
import { dirname, posix, relative, resolve } from 'node:path';
import { listProducts } from './list.js';
import { KINDS_FILE, KINDS_FOLDER, readKinds } from '../product/manifest/kinds.js';
import { WORKFLOWS_FILE } from '../product/manifest/workflows.js';
import { validateProductManifests, type ValidatedManifests } from '../graph/manifest-publication.js';

/**
 * How long a product folder's changes must be quiet before its catalogue is read (madarch-64o5.209): an editor saves
 * a file, its folder and the file beside it, and git writes an index and a lock for a command that only reads the
 * worktree — one publication follows all of them. Continuous edits also have a bounded wait.
 */
export const MANIFEST_QUIET_MS = 150;
export const MANIFEST_MAX_WAIT_MS = 1800;

/** The folder a product's kind declarations stand in: `madarch/kinds/<group>/<subgroup>/<kind>.yaml`. */
const CATALOGUE_FOLDERS: readonly string[] = [KINDS_FOLDER];
/** The files whose text the catalogue is: the metadata, workflows, the retired kinds layout and the lock naming its plugins. */
const CATALOGUE_FILES: readonly string[] = [KINDS_FILE, 'madarch/kinds.yaml', WORKFLOWS_FILE, 'madarch/plugins.lock', 'workspace.yaml'];

function pluginPaths(folder: string): Set<string> {
  const read = readKinds(folder);
  return new Set(read.present ? [...(read.manifest.plugins?.values() ?? [])].flatMap(plugin => {
    if (plugin.path === undefined) return [];
    const path = relative(folder, resolve(folder, plugin.path)).replaceAll('\\', '/');
    return path.startsWith('../') ? [] : [path];
  }) : []);
}

/**
 * Whether a change at this path can change the catalogue this folder's watcher publishes (madarch-64o5.209): the files
 * the catalogue is read from, the folders they stand in, the plugins it declares, and the templates its kinds name. An
 * event that names no path is read whole, because nothing says what moved.
 *
 * A product is a Git checkout, and a fill runs git in it: `git status` alone writes `.git/index` and its lock, and a
 * change there published a whole catalogue — validation, a store transaction and the state that answers every page
 * `503 publication: pending` — for a file no catalogue holds. A stream of such changes held that state for as long as
 * it lasted, at 100 % CPU, re-reading every `madarch/kinds/*.yaml` in a loop.
 */
function catalogueChange(path: string | undefined, event: string, plugins: ReadonlySet<string> | undefined): boolean {
  if (path === undefined) return true;
  if (CATALOGUE_FILES.includes(path)) return true;
  if (CATALOGUE_FOLDERS.some((folder) => path === folder || path.startsWith(`${folder}/`) || folder.startsWith(`${path}/`))) return true;
  if (path === 'templates' || (path.startsWith('templates/') && (event === 'rename' || ['.yaml', '.yml'].includes(posix.extname(path))))) return true;
  return [...(plugins ?? [])].some(plugin => path === plugin || plugin.startsWith(`${path}/`) || path === `${plugin}/plugin.json` || path === `${plugin}/contract.json`);
}

/** Invalid edits leave the previous graph transaction untouched. Each product serializes its publications. */
export function createManifestWatch(folders: readonly string[], publish: (value: ValidatedManifests) => Promise<void>, report: (line: string) => void, home?: string): { stop(): void; refresh(folder: string): Promise<void> } {
  const watchers = new Map<string, FSWatcher>();
  let homeWatcher: FSWatcher | undefined;
  const pending = new Map<string, Promise<void>>();
  /** The one publication a folder's quiet period asks for: a change during it restarts the period, never adds one. */
  const quiet = new Map<string, ReturnType<typeof setTimeout>>();
  const declaredPlugins = new Map(folders.map(folder => [folder, pluginPaths(folder)] as const));
  const maximum = new Map<string, ReturnType<typeof setTimeout>>();
  const dirty = new Set<string>();
  let stopped = false;
  const refresh = async (folder: string): Promise<void> => {
    const previous = pending.get(folder) ?? Promise.resolve();
    const work = previous.then(async () => {
      if (stopped || (home !== undefined && !watchers.has(folder))) return;
      const paths = pluginPaths(folder);
      declaredPlugins.set(folder, new Set([...(declaredPlugins.get(folder) ?? []), ...paths]));
      const read = validateProductManifests(folder);
      if (!read.ok) {
        for (const finding of read.findings) report(`${finding.file}:${finding.line}: ${finding.message}`);
        return;
      }
      if (read.value !== undefined) {
        await publish(read.value);
        declaredPlugins.set(folder, paths);
      }
    }).catch((error: unknown) => report(`${folder}:1: the manifest catalogue could not be published: ${String(error)}`));
    pending.set(folder, work);
    await work;
    if (pending.get(folder) === work) pending.delete(folder);
  };
  const flush = (folder: string): void => {
    const held = quiet.get(folder);
    if (held !== undefined) clearTimeout(held);
    quiet.delete(folder);
    const limit = maximum.get(folder);
    if (limit !== undefined) clearTimeout(limit);
    maximum.delete(folder);
    if (stopped) return;
    const active = pending.get(folder);
    if (active !== undefined) {
      if (!dirty.has(folder)) {
        dirty.add(folder);
        void active.finally(() => { if (dirty.delete(folder) && !stopped) flush(folder); });
      }
      return;
    }
    void refresh(folder);
  };
  const settle = (folder: string): void => {
    if (stopped) return;
    const held = quiet.get(folder);
    if (held !== undefined) clearTimeout(held);
    const timer = setTimeout(() => flush(folder), MANIFEST_QUIET_MS);
    timer.unref();
    quiet.set(folder, timer);
    if (!maximum.has(folder)) {
      const limit = setTimeout(() => flush(folder), MANIFEST_MAX_WAIT_MS);
      limit.unref();
      maximum.set(folder, limit);
    }
  };
  const watchFolder = (folder: string): void => {
    const watcher = watch(folder, { recursive: true, persistent: false }, (event, filename) => {
      if (catalogueChange(filename?.toString().replaceAll('\\', '/'), event, declaredPlugins.get(folder))) settle(folder);
    });
    watcher.on('error', (error) => report(`${folder}:1: the manifest watcher failed: ${error.message}`));
    watchers.set(folder, watcher);
  };
  const reconcile = (): void => {
    if (stopped || home === undefined) return;
    const listed = listProducts({ home });
    if (listed.outcome !== 'listed') { report(`${resolve(home)}:1: ${listed.message}`); return; }
    for (const finding of listed.unreadable) report(`${finding.file}:${finding.line}: ${finding.message}`);
    const wanted = new Set([...listed.products, ...listed.unreadable].map((product) => product.folder));
    // An installed own wiki outside the products home is still watched.
    for (const folder of folders) if (dirname(folder) !== resolve(home)) wanted.add(folder);
    for (const [folder, watcher] of watchers) {
      if (wanted.has(folder)) continue;
      watcher.close();
      watchers.delete(folder);
      declaredPlugins.delete(folder);
      dirty.delete(folder);
      const limit = maximum.get(folder);
      if (limit !== undefined) { clearTimeout(limit); maximum.delete(folder); }
      const held = quiet.get(folder);
      if (held !== undefined) { clearTimeout(held); quiet.delete(folder); }
    }
    for (const folder of wanted) {
      if (watchers.has(folder)) continue;
      try { watchFolder(folder); void refresh(folder); }
      catch (error) { report(`${folder}:1: the manifest watcher could not start: ${String(error)}`); }
    }
  };
  try {
    if (home === undefined) {
      for (const folder of folders) watchFolder(folder);
    } else {
      homeWatcher = watch(home, { persistent: false }, () => reconcile());
      homeWatcher.on('error', (error) => report(`${resolve(home)}:1: the products home watcher failed: ${error.message}`));
      reconcile();
    }
  } catch (error) {
    homeWatcher?.close();
    for (const watcher of watchers.values()) watcher.close();
    throw error;
  }
  return {
    refresh,
    stop: () => {
      stopped = true;
      homeWatcher?.close();
      for (const timer of quiet.values()) clearTimeout(timer);
      quiet.clear();
      for (const timer of maximum.values()) clearTimeout(timer);
      maximum.clear();
      dirty.clear();
      for (const watcher of watchers.values()) watcher.close();
    },
  };
}
