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
    !hosts.includes(url.hostname) ||
    invalidIdentity(url) ||
    url.search ||
    url.hash ||
    !url.pathname.slice(1)
  )
    throw new Error("Git URL is not allowed");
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
    if (!options.localPath) throw new Error("Local Git connections are not configured");
    const path = await options.localPath(location);
    const dir = (await git(path, ["rev-parse", "--absolute-git-dir"], signal)).toString().trim();
    await options.localPath(await realpath(dir));
    const common = (await git(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal))
      .toString()
      .trim();
    await options.localPath(await realpath(common));
    const bare = (await git(path, ["rev-parse", "--is-bare-repository"], signal)).toString().trim();
    const expected =
      bare === "true" ? dir : (await git(path, ["rev-parse", "--show-toplevel"], signal)).toString().trim();
    if (relative(path, await realpath(expected))) throw new Error("Select the Git repository root");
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

export function localSourcePolicy(allowed: readonly string[]) {
  return async (path: string) => {
    if (!isAbsolute(path)) throw new Error("An absolute source path is required");
    const source = await realpath(path);
    for (const folder of allowed) {
      const root = await realpath(folder).catch(() => null);
      if (!root) continue;
      const fromRoot = relative(root, source);
      if (fromRoot === "" || (!isAbsolute(fromRoot) && fromRoot !== ".." && !fromRoot.startsWith("../"))) return source;
    }
    throw new Error("The source path is not allowed");
  };
}
