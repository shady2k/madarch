import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { bundledPluginById, type BundledPlugin } from '../plugin/bundled.js';
import { bundledUpgradeOf } from '../plugin/bundled-upgrade.js';
import { parsePluginLock, PLUGINS_LOCK_FILE, type PluginLockEntry } from '../plugin/lock.js';
import { workingTreeFiles } from '../plugin/product-files.js';
import { readSourceTree, sourceTreeDigest } from '../plugin/source-tree.js';
import { validateProductManifests } from '../graph/manifest-publication.js';
import { ownRepository, runGit, runGitOutput } from './git.js';
import { readKinds } from './manifest/kinds.js';

const CATALOGUE = 'madarch/catalog.yaml';
type Upgrade = {
  readonly target: BundledPlugin;
  readonly digest: string;
  readonly lock: PluginLockEntry;
};
type Outcome = { prints: string[]; errors: string[] };

function newLock(text: string, upgrades: readonly Upgrade[], original: readonly PluginLockEntry[], path: string): string {
  const document = parseDocument(text);
  const entries = document.get('plugins');
  if (!isSeq(entries)) throw new Error(`${path}:1: the plugins sequence must be written directly to update it`);
  const edits: { start: number; end: number; value: string }[] = [];
  for (const { target, lock } of upgrades) {
    const node = entries.items.find(item => isMap(item) && item.get('id') === target.id);
    for (const [field, value] of [['version', target.version], ['closure', target.hash]] as const) {
      if (lock[field] === value) continue;
      const scalar = isMap(node) ? node.get(field, true) : undefined;
      if (!isScalar(scalar) || scalar.range == null) throw new Error(`${path}:1: write ${field} directly in the lock entry for ${target.id}`);
      const [start, end] = scalar.range;
      edits.push({ start, end, value });
    }
  }
  let written = text;
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    written = written.slice(0, start) + value + written.slice(end);
  }
  const read = parsePluginLock(written, path);
  const same = read.ok && read.entries.length === original.length && original.every((entry, index) => {
    const next = read.entries[index]!;
    const upgrade = upgrades.find(item => item.target.id === entry.id);
    return next.id === entry.id && next.path === entry.path
      && next.version === (upgrade?.target.version ?? entry.version)
      && next.closure === (upgrade?.target.hash ?? entry.closure);
  });
  if (!same) throw new Error(`${path}:1: updating the bundled entries would change other lock entries`);
  return written;
}

/** Validate the proposed files with the catalogue's own reader before changing the product. */
function checkCompatibility(folder: string, text: string, upgrades: readonly Upgrade[], existing: ReadonlySet<string>): string[] {
  const files = workingTreeFiles(folder);
  const overlays = new Map(upgrades.map(({ target }) => [target.folder, target.files] as const));
  const bytes = (path: string): string | Uint8Array | undefined => {
    if (path === PLUGINS_LOCK_FILE) return text;
    const folder = path.split('/').slice(0, 2).join('/');
    return overlays.get(folder)?.find(file => `${folder}/${file.path}` === path)?.content;
  };
  const replaced = (path: string) => path === PLUGINS_LOCK_FILE || overlays.has(path.split('/').slice(0, 2).join('/'));
  const read = validateProductManifests(folder, {
    ...files,
    has: path => replaced(path) ? bytes(path) !== undefined : files.has(path),
    text: path => replaced(path) ? binaryText(bytes(path)) : files.text(path),
    size: path => {
      if (!replaced(path)) return files.size(path);
      const content = bytes(path);
      return content === undefined ? null : Buffer.byteLength(content);
    },
  });
  return (read.ok ? [] : read.findings).filter(finding => !existing.has(findingKey(finding)))
    .map(({ file, line, message }) => `${file}:${line}: ${message}`);
}

function binaryText(content: string | Uint8Array | undefined): string | undefined {
  return content instanceof Uint8Array ? Buffer.from(content).toString('utf8') : content;
}

function findingKey(finding: { file: string; message: string }): string {
  return JSON.stringify([finding.file, finding.message]);
}

function git(folder: string, args: string[]): string {
  const result = runGitOutput(folder, ['--literal-pathspecs', ...args]);
  if (!result.ok) throw new Error(`${folder}:1: git ${args[0]} failed: ${result.output}`);
  return result.output;
}

function commitUpgrade(folder: string, catalogue: string, oldLock: string, text: string, upgrades: readonly Upgrade[]): string {
  const lock = join(folder, PLUGINS_LOCK_FILE);
  const paths = [...upgrades.map(({ target }) => target.folder), PLUGINS_LOCK_FILE];
  const files = [...new Set([PLUGINS_LOCK_FILE, ...upgrades.flatMap(({ target }) =>
    [...readSourceTree(join(folder, target.folder)), ...target.files].map(file => `${target.folder}/${file.path}`))])];
  if (!ownRepository(folder)) throw new Error(`${folder}:1: the product must have its own Git repository`);
  const head = git(folder, ['rev-parse', 'HEAD']);
  const checkInputs = (): void => {
    if (realpathSync(folder) !== folder || !lstatSync(dirname(lock)).isDirectory()
      || !lstatSync(lock).isFile() || readFileSync(lock, 'utf8') !== oldLock
      || readFileSync(join(folder, CATALOGUE), 'utf8') !== catalogue) {
      throw new Error(`${lock}:1: the product catalogue or lock changed during preparation`);
    }
    for (const { target, digest } of upgrades) {
      if (!lstatSync(join(folder, 'plugins')).isDirectory() || digest !== sourceTreeDigest(readSourceTree(join(folder, target.folder)))) {
        throw new Error(`${join(folder, target.folder)}:1: the plugin sources changed during preparation`);
      }
    }
    if (git(folder, ['rev-parse', 'HEAD']) !== head
      || git(folder, ['status', '--porcelain', '--untracked-files=all', '--', ...paths]) !== '') {
      throw new Error(`${lock}:1: commit the pending changes in the selected plugin folders and lock before updating`);
    }
  };
  checkInputs();
  const staging = mkdtempSync(join(folder, '.madarch-plugin-upgrade-'));
  const moved: string[] = [];
  let staged = false;
  let keepBackup = false;
  try {
    for (const { target } of upgrades) {
      for (const file of target.files) {
        const next = join(staging, 'next', target.folder, file.path);
        mkdirSync(dirname(next), { recursive: true });
        writeFileSync(next, file.content);
      }
      const next = join(staging, 'next', target.folder);
      if (sourceTreeDigest(readSourceTree(next)) !== sourceTreeDigest(target.files)) {
        throw new Error(`${next}:1: the prepared files do not match the bundled sources`);
      }
    }
    const nextLock = join(staging, 'next', PLUGINS_LOCK_FILE);
    mkdirSync(dirname(nextLock), { recursive: true });
    writeFileSync(nextLock, text, { mode: lstatSync(lock).mode & 0o777 });
    for (const path of paths) mkdirSync(dirname(join(staging, 'backup', path)), { recursive: true });
    checkInputs();
    // Move the lock last. Backups are retained until Git has recorded the same sources and lock.
    for (const path of paths) {
      renameSync(join(folder, path), join(staging, 'backup', path));
      moved.push(path);
      renameSync(join(staging, 'next', path), join(folder, path));
    }
    staged = true;
    git(folder, ['add', '-f', '-A', '--', ...files]);
    return git(folder, ['commit', '--only', '-m', 'Update bundled madarch plugins', '--', ...files]);
  } catch (error) {
    const failures: string[] = [];
    if (moved.length > 0) {
      const current = runGitOutput(folder, ['rev-parse', 'HEAD']);
      if (!current.ok || current.output !== head) {
        keepBackup = true;
        throw new Error(`${(error as Error).message}; Git HEAD changed. Check the commit and recover the previous files from ${join(staging, 'backup')}`);
      }
    }
    for (const path of moved.reverse()) {
      try {
        const live = join(folder, path);
        if (lstatSync(live, { throwIfNoEntry: false }) !== undefined) {
          renameSync(live, join(staging, 'next', path));
        }
        renameSync(join(staging, 'backup', path), live);
      } catch (failure) {
        failures.push(`${join(folder, path)}:1: ${(failure as Error).message}`);
      }
    }
    if (staged) {
      const reset = runGit(folder, ['--literal-pathspecs', 'reset', '--quiet', head, '--', ...files]);
      if (!reset.ok) failures.push(reset.output);
    }
    if (failures.length > 0) {
      keepBackup = true;
      throw new Error(`${(error as Error).message}; recovery failed: ${failures.join('\n')}. Review ${staging} before retrying`);
    }
    throw error;
  } finally {
    if (!keepBackup) rmSync(staging, { recursive: true, force: true });
  }
}

export function updateBundledPlugins(folder: string, offline: (operation: () => void) => void): Outcome {
  const path = join(folder, CATALOGUE);
  const lockPath = join(folder, PLUGINS_LOCK_FILE);
  const prints: string[] = [];
  try {
    const catalogue = readFileSync(path, 'utf8');
    const document = parseDocument(catalogue);
    if (document.errors.length > 0) return { prints, errors: [] };
    const plugins: unknown = document.toJS()?.plugins;
    if (!Array.isArray(plugins)) return { prints, errors: [] };
    if (realpathSync(folder) !== folder || !lstatSync(dirname(lockPath)).isDirectory() || !lstatSync(path).isFile()) {
      throw new Error(`${path}:1: the product path and catalogue for a plugin update must be unlinked`);
    }
    const recovery = readdirSync(folder).find(name => name.startsWith('.madarch-plugin-upgrade-'));
    if (recovery !== undefined) {
      throw new Error(`${join(folder, recovery)}:1: inspect the interrupted plugin upgrade and its backup before retrying`);
    }
    const stat = lstatSync(lockPath, { throwIfNoEntry: false });
    if (stat !== undefined && !stat.isFile()) throw new Error(`${lockPath}:1: the lock must be an unlinked file`);
    const locked = parsePluginLock(stat === undefined ? undefined : readFileSync(lockPath, 'utf8'), lockPath);
    if (!locked.ok) throw new Error(`${locked.file}:${locked.line}: ${locked.message}`);
    const baseline = readKinds(folder);
    if (!baseline.present) return { prints, errors: [] };
    const validation = validateProductManifests(folder);
    const findings = new Set(validation.ok ? [] : validation.findings.map(findingKey));
    const upgrades: Upgrade[] = [];
    for (const plugin of baseline.manifest.plugins?.values() ?? []) {
      if (bundledPluginById(plugin.id) === undefined) continue;
      if (plugins.filter(entry => entry?.id === plugin.id).length !== 1) {
        prints.push(`${path}:${plugin.line}: skipped bundled plugin ${plugin.id}: multiple declarations`);
        continue;
      }
      const lock = locked.entries.find(item => item.id === plugin.id);
      const match = bundledUpgradeOf(folder, plugin, lock);
      const location = join(folder, plugin.path ?? 'plugins');
      if (match.state === 'skipped') prints.push(`${location}:1: skipped bundled plugin ${plugin.id}: ${match.reason}`);
      if (match.state !== 'previous' || lock === undefined) continue;
      const proposed = { target: match.target, digest: match.digest, lock };
      const next = [...upgrades, proposed];
      let updatedLock: string;
      try {
        updatedLock = newLock(locked.text, next, locked.entries, lockPath);
      } catch (error) {
        prints.push(`${location}:1: skipped bundled plugin ${plugin.id}: ${(error as Error).message}`);
        continue;
      }
      const incompatible = checkCompatibility(folder, updatedLock, next, findings);
      if (incompatible.length > 0) {
        prints.push(`${location}:1: skipped bundled plugin ${plugin.id}: incompatible with this catalogue\n${incompatible.join('\n')}`);
      } else upgrades.push(proposed);
    }
    if (upgrades.length === 0) return { prints, errors: [] };
    const text = newLock(locked.text, upgrades, locked.entries, lockPath);
    offline(() => {
      const commit = commitUpgrade(folder, catalogue, locked.text, text, upgrades);
      for (const { target } of upgrades) {
        prints.push(`${join(folder, target.folder)}:1: updated bundled plugin ${target.id} and its lock entry`);
      }
      prints.push(commit);
    });
    return { prints, errors: [] };
  } catch (error) {
    return { prints, errors: [(error as Error).message] };
  }
}
