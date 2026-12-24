import { PublicOperationError } from "@madarch/contract-operations";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative } from "node:path";
import { git } from "./git-io.ts";

export interface GitConnectionOptions {
  readonly localPath?: (path: string) => Promise<string>;
  readonly hosts?: readonly string[];
  readonly transport?: (url: URL) => Readonly<Record<string, string>>;
}

function invalidIdentity(url: URL) {
  return Boolean(url.password || (url.protocol === "https:" && url.username));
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
  if (!hosts.includes(url.hostname)) throw new PublicOperationError("source_git_host_not_allowed");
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
    await run(cache, [
      "fetch",
      "--prune",
      "--no-recurse-submodules",
      "--no-auto-maintenance",
      "origin",
      "+refs/heads/*:refs/heads/*",
    ]);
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
    prepare: (location: string, cache: string, signal: AbortSignal, allowClone: boolean) =>
      isAbsolute(location)
        ? prepareLocal(location, signal)
        : prepareRemote(options, remote(location, options.hosts ?? []), cache, signal, allowClone),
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
