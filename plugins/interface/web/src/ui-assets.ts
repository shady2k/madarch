import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { bundle, createBundleStore, styleSources, type BundleStore } from "./build-prebuilt.ts";
import * as pre from "./prebuilt-assets.ts";
import { createThemeCssProvider, readThemeAsset } from "./theme-assets.ts";
import { createUiEventHub } from "./workspace-loader.ts";
export { bundle };
export type PrebuiltUiAssets = pre.PrebuiltUiAssets;

type ModuleSource = () => readonly (pre.UiSlotValue | UiModule | readonly UiModule[] | undefined)[];
type EntryItem = pre.IdentifiedUiModule & { fp: string; hash: string; basePath: string; url: string; css: UiModule };
const THEME_PREFIX = "/ui/theme/";
const addOnce = (seen: Set<string>, key: string): boolean => (seen.has(key) ? false : (seen.add(key), true));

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

function toContribution(mod: UiModule, url: string, cssFp: string, seen: Set<string>): UiContribution[] {
  if (mod.slot === "theme") {
    return addOnce(seen, "theme")
      ? [{ slot: "theme", version: mod.version, url: `/web.css?v=${cssFp}`, themeId: mod.themeId }]
      : [];
  }
  if (mod.slot !== "renderer") return named(mod, url, seen);
  const formats = mod.formats.filter((f) => addOnce(seen, `format:${f}`));
  return formats.length ? [{ slot: "renderer", version: mod.version, url, formats }] : [];
}

function resolveHash(
  item: pre.IdentifiedUiModule,
  entryPath: string | undefined,
  store: BundleStore,
  prebuilt?: PrebuiltUiAssets,
): string {
  const refHash = prebuilt && Object.hasOwn(prebuilt.byKey, item.key) ? prebuilt.byKey[item.key]?.hash : undefined;
  return (entryPath ? store.hashOf(entryPath) : undefined) ?? refHash ?? "";
}

function trackOne(
  item: pre.IdentifiedUiModule,
  seen: Map<string, pre.TrackedSlot>,
  invalidated: Set<string>,
  store: BundleStore,
  prebuilt?: PrebuiltUiAssets,
): EntryItem {
  const prev = seen.get(item.key);
  const entryPath = item.module.slot === "theme" ? undefined : item.module.entry;
  if (prev && prev.mod !== item.module && entryPath) store.invalidate(entryPath);
  const { next, changed } = pre.trackModuleChange(prev, item, resolveHash(item, entryPath, store, prebuilt));
  if (changed) invalidated.add(item.key);
  seen.set(item.key, next);
  const basePath = `/ui/${pre.slotPathId(item)}.js`;
  return { ...item, fp: next.fp, hash: next.hash, basePath, url: `${basePath}?v=${next.fp}`, css: next.css };
}

function diskPaths(read: ModuleSource, keep: (i: pre.IdentifiedUiModule, e: string) => boolean = () => true) {
  const out = new Set<string>();
  for (const i of pre.flattenSlotEntries(read())) {
    const e = i.module.slot !== "theme" && i.module.entry ? pre.nativeEntryPath(i.module.entry) : undefined;
    if (e && !pre.isBunfsPath(e) && keep(i, e)) out.add(e);
  }
  return [...out];
}

function createTracker(read: ModuleSource, store: BundleStore, prebuilt?: PrebuiltUiAssets) {
  const seen = new Map<string, pre.TrackedSlot>();
  const invalidated = new Set<string>();
  const unhashed = (i: pre.IdentifiedUiModule, e: string) => !resolveHash(i, e, store, prebuilt);
  return {
    entries: () => pre.flattenSlotEntries(read()).map((i) => trackOne(i, seen, invalidated, store, prebuilt)),
    prepare: () =>
      Promise.all(diskPaths(read, unhashed).map((e) => store.load(e).catch(() => undefined))).then(() => undefined),
    refresh: () => Promise.all(diskPaths(read).map((e) => store.refresh(e))).then(() => undefined),
    checkFor: (i: EntryItem): pre.PrebuiltCheck => ({ ...(i.hash ? { contentHash: i.hash } : {}), invalidated }),
  };
}

function createLookup(
  entries: () => EntryItem[],
  checkFor: (i: EntryItem) => pre.PrebuiltCheck,
  store: BundleStore,
  prebuilt?: PrebuiltUiAssets,
) {
  const prebuiltBlob = pre.createPrebuiltBlobCache(prebuilt);
  const emptyPageBlob = pre.jsBlob("export default undefined;\n");
  const find = (p: string) => entries().find((e) => e.module.slot !== "theme" && p.split("?")[0] === e.basePath);
  const font = (p: string) =>
    readThemeAsset(
      entries().map((i) => i.module),
      (p.split("?")[0] ?? "").slice(THEME_PREFIX.length),
    );
  const isAvailable = (f: EntryItem): Promise<boolean> =>
    pre.hasPrebuiltRef(prebuilt, f, checkFor(f)) || !f.module.entry
      ? Promise.resolve(true)
      : store.load(f.module.entry).then(
          () => true,
          () => false,
        );
  return {
    isAvailable,
    hasAsset: async (p: string) =>
      p.startsWith(THEME_PREFIX) ? Boolean(font(p)) : ((f) => (f ? isAvailable(f) : false))(find(p)),
    asset: async (p: string): Promise<Blob | undefined> => {
      if (p.startsWith(THEME_PREFIX)) return font(p);
      const f = find(p);
      if (!f) return undefined;
      const idx = pre.prebuiltModuleIndex(prebuilt, f, checkFor(f));
      return idx !== undefined ? prebuiltBlob(idx) : f.module.entry ? store.load(f.module.entry) : emptyPageBlob;
    },
  };
}

function toList(list: readonly EntryItem[]): UiContribution[] {
  const cssFp = pre.combinedCssFingerprint(list.map((e) => e.fp));
  const seen = new Set<string>();
  return list.flatMap((e) => toContribution(e.module, e.url, cssFp, seen));
}

async function resolveWorkspaceItems(
  list: readonly EntryItem[],
  all: readonly UiContribution[],
  isAvailable: (f: EntryItem) => Promise<boolean>,
) {
  const byUrl = new Map(list.map((e) => [e.url, e]));
  const out = await Promise.all(
    all
      .filter((i) => i.slot !== "theme")
      .map(async (i) => {
        const entry = byUrl.get(i.url);
        return i.slot === "renderer" || (entry && (await isAvailable(entry).catch(() => false))) ? i : undefined;
      }),
  );
  return out.filter((item) => item !== undefined);
}

export function uiAssets(
  read: ModuleSource,
  platformStyles: readonly string[] = [],
  prebuilt?: PrebuiltUiAssets,
  watchMs = 250,
) {
  const store = createBundleStore();
  const { entries, prepare, refresh, checkFor } = createTracker(read, store, prebuilt);
  const { hasAsset, asset, isAvailable } = createLookup(entries, checkFor, store, prebuilt);
  const { sync, ...pubEvents } = createUiEventHub(() => toList(entries()), watchMs, refresh, prepare);
  let last: EntryItem[] = [];
  const css = createThemeCssProvider(
    () => (last = entries()).map((item) => item.css),
    async (mods) => [
      ...platformStyles,
      ...(await Promise.all(
        last.filter((e) => mods.includes(e.css)).flatMap((i) => styleSources(i, store, prebuilt, checkFor(i))),
      )),
    ],
  );
  return {
    list: () => {
      const items = toList(entries());
      return (sync(items), items);
    },
    workspaceItems: () => {
      const list = entries();
      const all = toList(list);
      return (sync(all), resolveWorkspaceItems(list, all, isAvailable));
    },
    css,
    hasAsset,
    asset,
    ...pubEvents,
  };
}
