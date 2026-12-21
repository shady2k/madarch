import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { PLATFORM_MODULES } from "./platform.ts";
import {
  createPrebuiltBlobCache,
  flattenSlotEntries,
  hasPrebuiltRef,
  jsBlob,
  nativeEntryPath,
  prebuiltModuleIndex,
  prebuiltStyle,
  type IdentifiedUiModule,
  type PrebuiltUiAssets,
  type UiSlotValue,
} from "./prebuilt-assets.ts";
export type { PrebuiltUiAssets };
import { createThemeCssProvider, readThemeAsset } from "./theme-assets.ts";

type ModuleSource = () => readonly (UiSlotValue | UiModule | readonly UiModule[] | undefined)[];
const THEME_PREFIX = "/ui/theme/";
const EMPTY_PAGE_MODULE = "export default undefined;\n";

export async function bundle(entry: string): Promise<Blob> {
  const { outputs } = await Bun.build({
    entrypoints: [nativeEntryPath(entry)],
    target: "browser",
    minify: true,
    throw: true,
    define: { "process.env.NODE_ENV": '"production"' },
    external: [...PLATFORM_MODULES],
  });
  if (!outputs[0]) throw new Error("Web bundle is missing");
  return outputs[0];
}

const addOnce = (seen: Set<string>, key: string): boolean => (seen.has(key) ? false : (seen.add(key), true));

function namedContribution(
  mod: Extract<UiModule, { readonly slot: "component" | "page" }>,
  url: string,
  seen: Set<string>,
): UiContribution[] {
  const fw = mod.framework ? { framework: mod.framework } : {};
  if (mod.slot === "component") {
    return addOnce(seen, `component:${mod.componentId}`)
      ? [{ slot: mod.slot, version: mod.version, url, componentId: mod.componentId, ...fw }]
      : [];
  }
  return addOnce(seen, `page:${mod.pageId}`)
    ? [{ slot: mod.slot, version: mod.version, url, pageId: mod.pageId, page: mod.page, ...fw }]
    : [];
}

function toContribution(mod: UiModule, url: string, seen: Set<string>): UiContribution[] {
  if (mod.slot === "theme") {
    return addOnce(seen, "theme")
      ? [{ slot: mod.slot, version: mod.version, url: "/web.css", themeId: mod.themeId }]
      : [];
  }
  if (mod.slot === "renderer") {
    const formats = mod.formats.filter((format) => addOnce(seen, `format:${format}`));
    return formats.length ? [{ slot: mod.slot, version: mod.version, url, formats }] : [];
  }
  return namedContribution(mod, url, seen);
}

function cachedBundles() {
  const cache = new Map<string, Promise<Blob>>();
  return (entry: string): Promise<Blob> => {
    let built = cache.get(entry);
    if (!built) {
      built = bundle(entry).catch((error: unknown) => {
        cache.delete(entry);
        throw error;
      });
      cache.set(entry, built);
    }
    return built;
  };
}

export async function bundleStyleSource(entry: string): Promise<string> {
  const { outputs } = await Bun.build({
    entrypoints: [nativeEntryPath(entry)],
    target: "browser",
    minify: false,
    throw: true,
    packages: "external",
  });
  return outputs[0]?.text() ?? "";
}

function moduleCodeSource(item: IdentifiedUiModule, load: (e: string) => Promise<Blob>, prebuilt?: PrebuiltUiAssets) {
  const index = prebuiltModuleIndex(prebuilt, item);
  const code = index !== undefined ? prebuilt?.modules[index] : undefined;
  if (code !== undefined) return [Promise.resolve(code)];
  return item.module.slot !== "theme" && item.module.entry ? [load(item.module.entry).then((f) => f.text())] : [];
}

function styleSources(item: IdentifiedUiModule, load: (e: string) => Promise<Blob>, prebuilt?: PrebuiltUiAssets) {
  const mod = item.module;
  if (mod.slot === "theme") return [];
  if (mod.slot === "renderer") {
    const pre = prebuiltStyle(prebuilt, item);
    if (pre !== undefined) return [Promise.resolve(pre)];
    return mod.entry ? [bundleStyleSource(mod.entry).catch(() => "")] : [];
  }
  const sources = moduleCodeSource(item, load, prebuilt);
  if (mod.slot === "page") sources.push(Promise.resolve(JSON.stringify(mod.page)));
  return sources;
}

function createLookup(
  flatRead: () => IdentifiedUiModule[],
  load: (e: string) => Promise<Blob>,
  prebuilt?: PrebuiltUiAssets,
) {
  const prebuiltBlob = createPrebuiltBlobCache(prebuilt);
  const emptyPageBlob = jsBlob(EMPTY_PAGE_MODULE);
  const entries = () => flatRead().map((item, index) => ({ ...item, url: `/ui/${String(index)}.js` }));
  const findEntry = (p: string) => entries().find(({ url }) => p === url);
  const themeFont = (p: string) =>
    readThemeAsset(
      flatRead().map((i) => i.module),
      p.slice(THEME_PREFIX.length),
    );
  const hasAsset = async (assetPath: string): Promise<boolean> => {
    if (assetPath.startsWith(THEME_PREFIX)) return Boolean(themeFont(assetPath));
    const found = findEntry(assetPath);
    if (!found || found.module.slot === "theme") return false;
    if (hasPrebuiltRef(prebuilt, found) || !found.module.entry) return true;
    return load(found.module.entry).then(
      () => true,
      () => false,
    );
  };
  const asset = async (assetPath: string): Promise<Blob | undefined> => {
    if (assetPath.startsWith(THEME_PREFIX)) return themeFont(assetPath);
    const found = findEntry(assetPath);
    if (!found || found.module.slot === "theme") return undefined;
    const index = prebuiltModuleIndex(prebuilt, found);
    if (index !== undefined) return prebuiltBlob(index);
    return found.module.entry ? load(found.module.entry) : emptyPageBlob;
  };
  return { entries, hasAsset, asset };
}

export function uiAssets(read: ModuleSource, platformStyles: readonly string[] = [], prebuilt?: PrebuiltUiAssets) {
  const load = cachedBundles();
  let lastItems: IdentifiedUiModule[] = [];
  const flatRead = () => (lastItems = flattenSlotEntries(read()));
  const { entries, hasAsset, asset } = createLookup(flatRead, load, prebuilt);
  const themeCss = createThemeCssProvider(
    () => flatRead().map((item) => item.module),
    async (mods) => {
      const byMod = new Map(lastItems.map((item) => [item.module, item]));
      const items = mods.map((m, i) => byMod.get(m) ?? { key: `anon:${String(i)}`, module: m });
      return [...platformStyles, ...(await Promise.all(items.flatMap((item) => styleSources(item, load, prebuilt))))];
    },
  );
  return {
    list: (): UiContribution[] => {
      const seen = new Set<string>();
      return entries().flatMap(({ module, url }) => toContribution(module, url, seen));
    },
    css: themeCss,
    hasAsset,
    asset,
  };
}
