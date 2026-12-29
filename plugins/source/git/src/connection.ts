import { PublicOperationError } from "@madarch/contract-operations";
import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, relative } from "node:path";
import { git } from "./git-io.ts";

export interface GitConnectionOptions {
  readonly localPath?: (path: string) => Promise<string>;
  readonly hosts?: readonly string[];
  readonly transport?: (url: URL) => Readonly<Record<string, string>>;
}

function invalidIdentity(url: URL) {
  return Boolean(url.password || (url.protocol === "https:" && url.username));
}
function assertHostAllowed(url: URL, hosts: readonly string[]): void {
  if (hosts.length && !hosts.includes(url.hostname)) throw new PublicOperationError("source_git_host_not_allowed");
}
function remote(location: string, hosts: readonly string[]): URL {
  const url = URL.parse(location);
  if (
    !url ||
    !["https:", "ssh:"].includes(url.protocol) ||
    invalidIdentity(url) ||
    url.search ||
    url.hash ||
    !url.pathname.slice(1)
  )
    throw new PublicOperationError("source_git_url_invalid");
  assertHostAllowed(url, hosts);
  return url;
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

async function prepareRemote(
  options: GitConnectionOptions,
  url: URL,
  cache: string,
  signal: AbortSignal,
  allowClone: boolean,
  allowFetch = true,
) {
  const transport = options.transport?.(url);
  const run = (root: string, args: readonly string[]) => git(root, args, signal, undefined, undefined, transport, true);
  if (!(await exists(cache))) {
    if (!allowClone) throw new Error("Git source cache is missing; reconnect the source");
    const parent = dirname(cache);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    try {
      await run(parent, ["clone", "--bare", "--no-recurse-submodules", "--", url.href, cache]);
    } catch (err) {
      await remove(cache);
      throw err;
    }
  } else {
    if ((await run(cache, ["config", "--get", "remote.origin.url"])).toString().trim() !== url.href)
      throw new Error("Git source cache does not match the connection");
    if (allowFetch) {
      await run(cache, [
        "fetch",
        "--prune",
        "--no-recurse-submodules",
        "--no-auto-maintenance",
        "origin",
        "+refs/heads/*:refs/heads/*",
      ]);
    }
  }
  return cache;
}
const remove = (cache: string) => rm(cache, { recursive: true, force: true });
export function gitConnection(options: GitConnectionOptions) {
  async function prepareLocal(location: string, signal: AbortSignal) {
    if (!options.localPath) throw new PublicOperationError("access_denied");
    const path = await options.localPath(location);
    const dir = (
      await git(path, ["rev-parse", "--absolute-git-dir"], signal).catch(() => {
        signal.throwIfAborted();
        throw new PublicOperationError("source_git_root_required");
      })
    )
      .toString()
      .trim();
    await options.localPath(await realpath(dir));
    const common = (await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal))
      .toString()
      .trim();
    await options.localPath(await realpath(common));
    const bare = (await git(path, ["rev-parse", "--is-bare-repository"], signal)).toString().trim();
    const expected =
      bare === "true" ? dir : (await git(path, ["rev-parse", "--show-toplevel"], signal)).toString().trim();
    if (relative(path, await realpath(expected))) throw new PublicOperationError("source_git_root_required");
    return path;
  }
  return {
    prepareLocal,
    prepare: (location: string, cache: string, signal: AbortSignal, allowClone: boolean, allowFetch = true) =>
      isAbsolute(location)
        ? prepareLocal(location, signal)
        : prepareRemote(options, remote(location, options.hosts ?? []), cache, signal, allowClone, allowFetch),
    title: (location: string, path: string) =>
      basename(isAbsolute(location) ? path : remote(location, options.hosts ?? []).pathname).replace(/\.git$/, ""),
    remove,
  };
}

function within(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot === "" || (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith("../"));
}

function assertAbsoluteSourcePath(path: string): void {
  if (!isAbsolute(path) || path.includes("\0")) throw new PublicOperationError("source_absolute_path_required");
}

function unrestrictedLocation(path: string): Promise<string> {
  return realpath(path).catch(() => {
    throw new PublicOperationError("source_location_unavailable");
  });
}

export interface SourceFolderEntry {
  readonly name: string;
  readonly path: string;
  readonly git?: boolean;
}

export interface SourceFolderListing {
  readonly path: string | null;
  readonly parent: string | null;
  readonly roots: readonly string[];
  readonly items: readonly SourceFolderEntry[];
}

export function localSourcePolicy(allowed: readonly string[]) {
  return async (path: string) => {
    assertAbsoluteSourcePath(path);
    if (!allowed.length) return unrestrictedLocation(path);
    const source = await realpath(path).catch(() => undefined);
    for (const folder of allowed) {
      const root = await realpath(folder).catch(() => undefined);
      if (!root) continue;
      if (source && within(root, source)) return source;
      if (!source && [folder, root].some((allowedRoot) => within(allowedRoot, path))) {
        throw new PublicOperationError("source_location_unavailable");
      }
    }
    throw new PublicOperationError("source_root_not_allowed");
  };
}

async function allowedSourceRoots(allowed: readonly string[]): Promise<string[]> {
  const roots: string[] = [];
  for (const folder of allowed) {
    const root = await realpath(folder).catch(() => undefined);
    if (!root || roots.includes(root)) continue;
    const info = await stat(root).catch(() => undefined);
    if (info?.isDirectory()) roots.push(root);
  }
  return roots;
}

async function isRepository(path: string): Promise<boolean> {
  try {
    await stat(join(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

async function folderEntry(
  parent: string,
  root: string,
  entry: { readonly name: string },
): Promise<SourceFolderEntry | undefined> {
  const path = join(parent, entry.name);
  const resolved = await realpath(path).catch(() => undefined);
  if (!resolved || !within(root, resolved)) return undefined;
  const info = await stat(resolved).catch(() => undefined);
  if (!info?.isDirectory()) return undefined;
  return { name: entry.name, path, ...((await isRepository(resolved)) ? { git: true } : {}) };
}

async function directoryEntries(
  canonical: string,
  root: string,
  signal?: AbortSignal,
): Promise<readonly SourceFolderEntry[]> {
  const entries = await readdir(canonical, { withFileTypes: true }).catch(() => {
    throw new PublicOperationError("source_location_unavailable");
  });
  const items: SourceFolderEntry[] = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    const item = await folderEntry(canonical, root, entry);
    if (item) items.push(item);
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return Object.freeze(items);
}

async function requestedFolder(requested: string, roots: readonly string[]) {
  assertAbsoluteSourcePath(requested);
  const canonical = await realpath(requested).catch(() => {
    throw new PublicOperationError("source_location_unavailable");
  });
  const root = roots.find((candidate) => within(candidate, canonical));
  if (!root) throw new PublicOperationError("source_root_not_allowed");
  const info = await stat(canonical).catch(() => undefined);
  if (!info?.isDirectory()) throw new PublicOperationError("source_location_unavailable");
  return { canonical, root };
}

async function folderListing(
  requested: string,
  roots: readonly string[],
  signal?: AbortSignal,
): Promise<SourceFolderListing> {
  const { canonical, root } = await requestedFolder(requested, roots);
  const items = await directoryEntries(canonical, root, signal);
  const parent = canonical === root ? null : dirname(canonical);
  return Object.freeze({
    path: canonical,
    parent: parent !== null && within(root, parent) ? parent : null,
    roots,
    items,
  });
}

async function unrestrictedFolderListing(requested: string, signal?: AbortSignal): Promise<SourceFolderListing> {
  assertAbsoluteSourcePath(requested);
  const canonical = await realpath(requested).catch(() => {
    throw new PublicOperationError("source_location_unavailable");
  });
  const info = await stat(canonical).catch(() => undefined);
  if (!info?.isDirectory()) throw new PublicOperationError("source_location_unavailable");
  const root = parse(canonical).root;
  const items = await directoryEntries(canonical, root, signal);
  const parent = canonical === root ? null : dirname(canonical);
  return Object.freeze({
    path: canonical,
    parent: parent !== null && within(root, parent) ? parent : null,
    roots: Object.freeze([] as string[]),
    items,
  });
}

async function defaultSourceFolder(): Promise<string> {
  for (const candidate of [homedir(), process.cwd(), parse(process.cwd()).root]) {
    if (!candidate || !isAbsolute(candidate)) continue;
    const canonical = await realpath(candidate).catch(() => undefined);
    if (!canonical) continue;
    const info = await stat(canonical).catch(() => undefined);
    if (info?.isDirectory()) return canonical;
  }
  throw new PublicOperationError("source_location_unavailable");
}

export function localSourceFolders(allowed: readonly string[]) {
  return async (requested?: string, signal?: AbortSignal): Promise<SourceFolderListing> => {
    signal?.throwIfAborted();
    if (!allowed.length) {
      const path = requested ?? (await defaultSourceFolder());
      return unrestrictedFolderListing(path, signal);
    }
    const roots = await allowedSourceRoots(allowed);
    if (!roots.length) throw new PublicOperationError("source_location_unavailable");
    if (requested !== undefined) return folderListing(requested, roots, signal);
    const items = await Promise.all(
      roots.map(async (path) => ({
        name: path,
        path,
        ...((await isRepository(path)) ? { git: true } : {}),
      })),
    );
    return Object.freeze({ path: null, parent: null, roots, items: Object.freeze(items) });
  };
}
