import { resolve } from "node:path";
import { PLATFORM_MODULES } from "./platform.ts";
import { contentHash, nativeEntryPath } from "./prebuilt-assets.ts";

export const baseBuild = (e: string) => ({
  entrypoints: [nativeEntryPath(e)],
  target: "browser" as const,
  throw: true,
});

async function buildModule(entry: string, metafile = false) {
  const { outputs, metafile: metadata } = await Bun.build({
    ...baseBuild(entry),
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    external: [...PLATFORM_MODULES],
    metafile,
  });
  if (!outputs[0]) throw new Error("Web bundle is missing");
  return { blob: outputs[0], inputs: Object.keys(metadata?.inputs ?? {}) };
}

export async function bundle(entry: string): Promise<Blob> {
  return (await buildModule(entry)).blob;
}

export type InputStamp = (file: string) => Promise<string | undefined>;

function createDiskScan(signature: InputStamp) {
  const scanned = new Map<string, ReturnType<InputStamp>>();
  return (file: string) => {
    const previous = scanned.get(file);
    if (previous) return previous;
    const next = signature(file);
    scanned.set(file, next);
    return next;
  };
}

type Input = readonly [file: string, stamp: string | undefined];
type BuiltEntry = { readonly blob: Blob; readonly hash: string; readonly inputs: readonly Input[] };

async function buildEntry(
  key: string,
  signature?: InputStamp,
  before?: ReadonlyMap<string, Input[1]>,
): Promise<BuiltEntry> {
  const entry = resolve(key);
  const cwd = process.cwd();
  const entryStamp = before?.has(entry) ? before.get(entry) : await signature?.(entry);
  const { blob, inputs } = await buildModule(key, signature !== undefined);
  const files = new Set([entry, ...inputs.map((file) => resolve(cwd, file))]);
  // Known inputs retain their pre-build stamps so an edit during compilation is seen on the next tick.
  const stamped = [...files].map(
    async (file): Promise<Input> => [
      file,
      file === entry ? entryStamp : before?.has(file) ? before.get(file) : await signature?.(file),
    ],
  );
  return { blob, hash: contentHash(await blob.text()), inputs: await Promise.all(stamped) };
}

function createEntryCache(signature?: InputStamp) {
  const cache = new Map<string, Promise<BuiltEntry>>();
  const hashes = new Map<string, string>();
  function rebuild(key: string, before?: ReadonlyMap<string, Input[1]>) {
    const previous = cache.get(key);
    const next = buildEntry(key, signature, before).then(
      (built) => {
        if (cache.get(key) === next) hashes.set(key, built.hash);
        return built;
      },
      (error: unknown) => {
        if (cache.get(key) === next) {
          if (previous) cache.set(key, previous);
          else cache.delete(key);
        }
        if (previous) return previous;
        throw error;
      },
    );
    cache.set(key, next);
    return next;
  }
  return { cache, hashes, rebuild };
}

export function createBundleStore(signature?: InputStamp) {
  const { cache, hashes, rebuild } = createEntryCache(signature);
  async function refresh(key: string, scan: ReturnType<typeof createDiskScan>) {
    const pending = cache.get(key);
    if (!pending) {
      await rebuild(key);
      return true;
    }
    const { inputs } = await pending;
    const next = await Promise.all(inputs.map(async ([file]): Promise<Input> => [file, await scan(file)]));
    if (cache.get(key) !== pending || !next.some(([, stamp], i) => inputs[i]?.[1] !== stamp)) return false;
    const built = await rebuild(key, new Map(next));
    return built.hash !== (await pending).hash;
  }
  return {
    hashOf: (entry: string) => hashes.get(nativeEntryPath(entry)),
    invalidate: (entry: string) => {
      const key = nativeEntryPath(entry);
      cache.delete(key);
      hashes.delete(key);
    },
    load: (entry: string) => {
      const key = nativeEntryPath(entry);
      return (cache.get(key) ?? rebuild(key)).then((b) => b.blob);
    },
    refresh: async (keys: readonly string[] = [...cache.keys()]) => {
      if (!signature) return false;
      const scan = createDiskScan(signature);
      return (await Promise.all(keys.map((key) => refresh(key, scan).catch(() => false)))).some(Boolean);
    },
  };
}

export type BundleStore = ReturnType<typeof createBundleStore>;
