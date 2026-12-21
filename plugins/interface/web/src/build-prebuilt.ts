import type { UiContribution } from "@madarch/contract-ui";
import { PLATFORM_MODULES } from "./platform.ts";
import { buildRuntimeBlob } from "./platform-assets.ts";
import {
  contentHash,
  contributionKey,
  flattenSlotEntries,
  nativeEntryPath,
  prebuiltModuleIndex,
  prebuiltStyle,
  uiModuleId,
  type IdentifiedUiModule,
  type PrebuiltCheck,
  type PrebuiltModuleRef,
  type PrebuiltUiAssets,
  type UiSlotValue,
} from "./prebuilt-assets.ts";

interface BuildPrebuiltOptions {
  readonly shellEntry: string;
  readonly localizationEntry?: string;
}
type BuiltEntry = { readonly blob: Blob; readonly hash: string };
const baseBuild = (e: string) => ({ entrypoints: [nativeEntryPath(e)], target: "browser" as const, throw: true });

export async function bundle(entry: string): Promise<Blob> {
  const { outputs } = await Bun.build({
    ...baseBuild(entry),
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    external: [...PLATFORM_MODULES],
  });
  if (!outputs[0]) throw new Error("Web bundle is missing");
  return outputs[0];
}

export const bundleStyleSource = async (entry: string): Promise<string> =>
  (await Bun.build({ ...baseBuild(entry), minify: false, packages: "external" })).outputs[0]?.text() ?? "";

export function createBundleStore() {
  const cache = new Map<string, Promise<BuiltEntry>>();
  const hashes = new Map<string, string>();
  const buildEntry = (key: string): Promise<BuiltEntry> =>
    bundle(key).then(async (blob) => {
      const hash = contentHash(await blob.text());
      hashes.set(key, hash);
      return { blob, hash };
    });
  return {
    hashOf: (entry: string) => hashes.get(nativeEntryPath(entry)),
    invalidate: (entry: string) => {
      const key = nativeEntryPath(entry);
      cache.delete(key);
      hashes.delete(key);
    },
    load: (entry: string): Promise<Blob> => {
      const key = nativeEntryPath(entry);
      const hit = cache.get(key);
      if (hit) return hit.then((b) => b.blob);
      const p = buildEntry(key).catch((err: unknown) => {
        if (cache.get(key) === p) cache.delete(key);
        throw err;
      });
      cache.set(key, p);
      return p.then((b) => b.blob);
    },
    refresh: async (entry: string) => {
      const key = nativeEntryPath(entry);
      const built = await buildEntry(key).catch(() => undefined);
      if (built) cache.set(key, Promise.resolve(built));
    },
  };
}

export type BundleStore = ReturnType<typeof createBundleStore>;

function moduleText(item: IdentifiedUiModule, store: BundleStore, prebuilt?: PrebuiltUiAssets, check?: PrebuiltCheck) {
  const code = prebuilt?.modules[prebuiltModuleIndex(prebuilt, item, check) ?? -1];
  if (code !== undefined) return [Promise.resolve(code)];
  return item.module.slot !== "theme" && item.module.entry ? [store.load(item.module.entry).then((f) => f.text())] : [];
}

export function styleSources(
  item: IdentifiedUiModule,
  store: BundleStore,
  prebuilt?: PrebuiltUiAssets,
  check?: PrebuiltCheck,
) {
  const mod = item.module;
  if (mod.slot === "theme") return [];
  if (mod.slot === "renderer") {
    const cached = prebuiltStyle(prebuilt, item, check);
    if (cached !== undefined) return [Promise.resolve(cached)];
    return mod.entry ? [bundleStyleSource(mod.entry).catch(() => "")] : [];
  }
  const sources = moduleText(item, store, prebuilt, check);
  if (mod.slot === "page") sources.push(Promise.resolve(JSON.stringify(mod.page)));
  return sources;
}

const bundleEntryText = async (entry: string): Promise<string> => (await bundle(entry)).text();

async function collectModuleBundles(items: readonly IdentifiedUiModule[]) {
  const modules: string[] = [];
  const byPath = new Map<string, number>();
  const byKey: Record<string, PrebuiltModuleRef> = {};
  const styles: Record<string, string> = {};
  for (const item of items) {
    if (item.module.slot === "theme" || !item.module.entry) continue;
    const entry = nativeEntryPath(item.module.entry);
    let index = byPath.get(entry);
    if (index === undefined) {
      index = modules.length;
      byPath.set(entry, index);
      modules.push(await bundleEntryText(entry));
    }
    const code = modules[index] ?? "";
    byKey[item.key] = {
      index,
      slot: item.module.slot,
      id: uiModuleId(item.module),
      entry,
      version: item.module.version,
      hash: contentHash(code),
    };
    if (item.module.slot === "renderer") styles[item.key] = await bundleStyleSource(entry).catch(() => "");
  }
  return { modules, byKey, styles };
}

export interface UiUpdateEvent {
  readonly revision: number;
  readonly changed: readonly UiContribution[];
  readonly removed: readonly { readonly slot: UiContribution["slot"]; readonly id: string }[];
  readonly themeUrl?: string;
}

const removedId = (item: UiContribution): string =>
  item.componentId ?? item.pageId ?? item.themeId ?? (item.formats ?? []).join(",");

function collectChanged(prev: ReadonlyMap<string, UiContribution>, nextMap: ReadonlyMap<string, UiContribution>) {
  const changed: UiContribution[] = [];
  let themeUrl: string | undefined;
  for (const [key, item] of nextMap) {
    if (prev.get(key)?.url === item.url) continue;
    if (item.slot === "theme") themeUrl = item.url;
    else changed.push(item);
  }
  return { changed, themeUrl };
}

export function diffSnapshot(prev: ReadonlyMap<string, UiContribution>, next: readonly UiContribution[], rev: number) {
  const nextMap = new Map(next.map((item) => [contributionKey(item), item]));
  const { changed, themeUrl } = collectChanged(prev, nextMap);
  const removed = [...prev.entries()]
    .filter(([key]) => !nextMap.has(key))
    .map(([, item]) => ({ slot: item.slot, id: removedId(item) }));
  return changed.length || removed.length || themeUrl
    ? { revision: rev, changed, removed, ...(themeUrl ? { themeUrl } : {}) }
    : undefined;
}

export async function buildPrebuiltUiAssets(
  sources: readonly UiSlotValue[],
  options: BuildPrebuiltOptions,
): Promise<PrebuiltUiAssets> {
  const [shell, platformRuntime, localization, collected] = await Promise.all([
    bundleEntryText(options.shellEntry),
    buildRuntimeBlob().then((blob) => blob.text()),
    options.localizationEntry ? bundleEntryText(options.localizationEntry) : Promise.resolve(""),
    collectModuleBundles(flattenSlotEntries(sources)),
  ]);
  return { shell, platformRuntime, localization, ...collected };
}
