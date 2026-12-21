import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { PLATFORM_MODULES } from "./platform.ts";
import * as pre from "./prebuilt-assets.ts";
import { createThemeCssProvider, readThemeAsset } from "./theme-assets.ts";
import { createUiEventHub } from "./workspace-loader.ts";
export type PrebuiltUiAssets = pre.PrebuiltUiAssets;

type ModuleSource = () => readonly (pre.UiSlotValue | UiModule | readonly UiModule[] | undefined)[];
type EntryItem = pre.IdentifiedUiModule & { fp: string; basePath: string; url: string; css: UiModule };
type Loader = (entry: string, fp: string) => Promise<Blob>;
type CheckFn = (item: EntryItem) => pre.PrebuiltCheck;
const THEME_PREFIX = "/ui/theme/";
const addOnce = (seen: Set<string>, key: string): boolean => (seen.has(key) ? false : (seen.add(key), true));
const baseBuild = (e: string) => ({ entrypoints: [pre.nativeEntryPath(e)], target: "browser" as const, throw: true });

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

function named(
  mod: Extract<UiModule, { slot: "component" | "page" }>,
  url: string,
  seen: Set<string>,
): UiContribution[] {
  const id = mod.slot === "component" ? mod.componentId : mod.pageId;
  if (!addOnce(seen, `${mod.slot}:${id}`)) return [];
  const fw = mod.framework ? { framework: mod.framework } : {};
  return mod.slot === "component"
    ? [{ slot: "component", version: mod.version, url, componentId: id, ...fw }]
    : [{ slot: "page", version: mod.version, url, pageId: id, page: mod.page, ...fw }];
}

function toContribution(mod: UiModule, url: string, fp: string, seen: Set<string>): UiContribution[] {
  if (mod.slot === "theme") {
    return addOnce(seen, "theme")
      ? [{ slot: "theme", version: mod.version, url: `/web.css?v=${fp}`, themeId: mod.themeId }]
      : [];
  }
  if (mod.slot === "renderer") {
    const formats = mod.formats.filter((f) => addOnce(seen, `format:${f}`));
    return formats.length ? [{ slot: "renderer", version: mod.version, url, formats }] : [];
  }
  return named(mod, url, seen);
}

function cachedBundles(): Loader {
  const cache = new Map<string, { readonly fp: string; readonly p: Promise<Blob> }>();
  return (entry, fp) => {
    const hit = cache.get(entry);
    if (hit?.fp === fp) return hit.p;
    const p = bundle(entry).catch((err: unknown) => {
      if (cache.get(entry)?.p === p) cache.delete(entry);
      throw err;
    });
    cache.set(entry, { fp, p });
    return p;
  };
}

function moduleCode(item: EntryItem, load: Loader, prebuilt?: PrebuiltUiAssets, check?: pre.PrebuiltCheck) {
  const code = prebuilt?.modules[pre.prebuiltModuleIndex(prebuilt, item, check) ?? -1];
  if (code !== undefined) return [Promise.resolve(code)];
  return item.module.slot !== "theme" && item.module.entry
    ? [load(item.module.entry, item.fp).then((f) => f.text())]
    : [];
}

function styleSources(item: EntryItem, load: Loader, prebuilt?: PrebuiltUiAssets, check?: pre.PrebuiltCheck) {
  const mod = item.module;
  if (mod.slot === "theme") return [];
  if (mod.slot === "renderer") {
    const cached = pre.prebuiltStyle(prebuilt, item, check);
    return cached !== undefined
      ? [Promise.resolve(cached)]
      : mod.entry
        ? [bundleStyleSource(mod.entry).catch(() => "")]
        : [];
  }
  const sources = moduleCode(item, load, prebuilt, check);
  if (mod.slot === "page") sources.push(Promise.resolve(JSON.stringify(mod.page)));
  return sources;
}

function createTracker(read: ModuleSource) {
  const seen = new Map<string, pre.TrackedSlot>();
  const invalidated = new Set<string>();
  const entries = (): EntryItem[] =>
    pre.flattenSlotEntries(read()).map((item, i) => {
      const prev = seen.get(item.key);
      const { next, changed } = pre.trackModuleChange(prev, item);
      if (changed) invalidated.add(item.key);
      if (!prev || changed) seen.set(item.key, next);
      const basePath = `/ui/${String(i)}.js`;
      return { ...item, fp: next.fp, basePath, url: `${basePath}?v=${next.fp}`, css: next.css };
    });
  return { entries, checkFor: (item: EntryItem): pre.PrebuiltCheck => ({ fingerprint: item.fp, invalidated }) };
}

function createLookup(entries: () => EntryItem[], checkFor: CheckFn, load: Loader, prebuilt?: PrebuiltUiAssets) {
  const prebuiltBlob = pre.createPrebuiltBlobCache(prebuilt);
  const emptyPageBlob = pre.jsBlob("export default undefined;\n");
  const find = (p: string) => entries().find((e) => e.module.slot !== "theme" && p.split("?")[0] === e.basePath);
  const font = (p: string) =>
    readThemeAsset(
      entries().map((i) => i.module),
      (p.split("?")[0] ?? "").slice(THEME_PREFIX.length),
    );
  return {
    hasAsset: async (p: string): Promise<boolean> => {
      if (p.startsWith(THEME_PREFIX)) return Boolean(font(p));
      const f = find(p);
      if (!f) return false;
      return pre.hasPrebuiltRef(prebuilt, f, checkFor(f)) || !f.module.entry
        ? true
        : load(f.module.entry, f.fp).then(
            () => true,
            () => false,
          );
    },
    asset: async (p: string): Promise<Blob | undefined> => {
      if (p.startsWith(THEME_PREFIX)) return font(p);
      const f = find(p);
      if (!f) return undefined;
      const idx = pre.prebuiltModuleIndex(prebuilt, f, checkFor(f));
      return idx !== undefined ? prebuiltBlob(idx) : f.module.entry ? load(f.module.entry, f.fp) : emptyPageBlob;
    },
  };
}

export function uiAssets(
  read: ModuleSource,
  platformStyles: readonly string[] = [],
  prebuilt?: PrebuiltUiAssets,
  watchMs = 250,
) {
  const load = cachedBundles();
  const { entries, checkFor } = createTracker(read);
  const { hasAsset, asset } = createLookup(entries, checkFor, load, prebuilt);
  const listRaw = () => {
    const seen = new Set<string>();
    return entries().flatMap((e) => toContribution(e.module, e.url, e.fp, seen));
  };
  const { sync, ...pubEvents } = createUiEventHub(listRaw, watchMs);
  let last: EntryItem[] = [];
  const css = createThemeCssProvider(
    () => (last = entries()).map((item) => item.css),
    async (mods) => [
      ...platformStyles,
      ...(await Promise.all(
        last.filter((e) => mods.includes(e.css)).flatMap((i) => styleSources(i, load, prebuilt, checkFor(i))),
      )),
    ],
  );
  return {
    list: () => {
      const items = listRaw();
      sync(items);
      return items;
    },
    css,
    hasAsset,
    asset,
    ...pubEvents,
  };
}
