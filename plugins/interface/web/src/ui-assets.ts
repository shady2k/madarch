import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { styleSources } from "./build-prebuilt.ts";
import { createBundleStore, type BundleStore, type InputStamp } from "./bundle-store.ts";
import * as pre from "./prebuilt-assets.ts";
import { rendererMetadata } from "./renderer-metadata.ts";
import { createThemeCssProvider, readThemeAsset } from "./theme-assets.ts";
import { createTracker, type EntryItem } from "./ui-tracker.ts";
import { createUiEventHub } from "./workspace-loader.ts";

export type PrebuiltUiAssets = pre.PrebuiltUiAssets;

type ModuleSource = () => readonly (pre.UiSlotValue | UiModule | readonly UiModule[] | undefined)[];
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
  if (mod.slot === "component") {
    const metadata = rendererMetadata(mod);
    if (metadata) return [{ slot: "component", version: mod.version, url, componentId: mod.componentId, ...metadata }];
    return [{ slot: "component", version: mod.version, url, componentId: mod.componentId, ...fw }];
  }
  return [{ slot: "page", version: mod.version, url, pageId: id, page: mod.page, ...fw }];
}

function toContribution(mod: UiModule, url: string, cssQuery: string, seen: Set<string>): UiContribution[] {
  if (mod.slot === "object-extension") return [mod];
  if (mod.slot === "theme") {
    return addOnce(seen, "theme")
      ? [
          {
            slot: "theme",
            version: mod.version,
            url: `/web.css?${cssQuery}`,
            themeId: mod.themeId,
            ...(mod.entry ? { runtimeUrl: url } : {}),
          },
        ]
      : [];
  }
  if (mod.slot !== "renderer") return named(mod, url, seen);
  const formats = mod.formats.filter((f) => addOnce(seen, `format:${f}`));
  return formats.length ? [{ slot: "renderer", version: mod.version, url, formats }] : [];
}

function createLookup(
  entries: () => EntryItem[],
  checkFor: (i: EntryItem) => pre.PrebuiltCheck,
  store: BundleStore,
  prebuilt?: PrebuiltUiAssets,
) {
  const prebuiltBlob = pre.createPrebuiltBlobCache(prebuilt);
  const emptyPageBlob = pre.jsBlob(pre.EMPTY_PAGE_SOURCE);
  const find = (p: string) =>
    entries().find(
      (e) =>
        e.module.slot !== "object-extension" &&
        (e.module.slot !== "theme" || Boolean(e.module.entry)) &&
        p.split("?")[0] === e.basePath,
    );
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
  const readAsset = assetReader(find, font, prebuiltBlob, emptyPageBlob, store, prebuilt, checkFor);
  return {
    isAvailable,
    hasAsset: async (p: string) =>
      p.startsWith(THEME_PREFIX) ? Boolean(font(p)) : ((f) => (f ? isAvailable(f) : false))(find(p)),
    asset: async (p: string): Promise<Blob | undefined> => (await readAsset(p))?.blob,
    readAsset,
  };
}

function assetReader(
  find: (p: string) => EntryItem | undefined,
  font: (p: string) => Blob | undefined,
  prebuiltBlob: (i: number) => Blob,
  emptyPageBlob: Blob,
  store: BundleStore,
  prebuilt: PrebuiltUiAssets | undefined,
  checkFor: (i: EntryItem) => pre.PrebuiltCheck,
) {
  return async (p: string) => {
    if (p.startsWith(THEME_PREFIX)) {
      const blob = font(p);
      return blob && { blob, immutable: true };
    }
    const f = find(p);
    if (!f) return undefined;
    const idx = pre.prebuiltModuleIndex(prebuilt, f, checkFor(f));
    if (idx !== undefined)
      return { blob: prebuiltBlob(idx), immutable: matchesVersion(p, f, prebuilt?.byKey[f.key]?.hash) };
    if (!f.module.entry) return { blob: emptyPageBlob, immutable: matchesVersion(p, f, pre.EMPTY_PAGE_HASH) };
    const blob = await store.load(f.module.entry);
    return { blob, immutable: matchesVersion(p, f, store.hashOf(f.module.entry)) };
  };
}

const matchesVersion = (path: string, entry: EntryItem, hash: string | undefined): boolean =>
  hash !== undefined && hash !== "" && path === entry.url && path === `${entry.basePath}?v=${hash}`;

function toList(list: readonly EntryItem[], immutableCss: boolean): UiContribution[] {
  const cssFp = pre.combinedCssFingerprint(list.map((e) => e.fp));
  const query = `${immutableCss ? "rev" : "v"}=${cssFp}`;
  const seen = new Set<string>();
  return list.flatMap((e) => toContribution(e.module, e.url, query, seen));
}

async function resolveWorkspaceItems(
  list: readonly EntryItem[],
  all: readonly UiContribution[],
  isAvailable: (f: EntryItem) => Promise<boolean>,
) {
  const byUrl = new Map(list.map((e) => [e.url, e]));
  const out = await Promise.all(
    all
      .filter((i) => i.slot !== "theme" || Boolean(i.runtimeUrl))
      .map(async (i) => {
        if (i.slot === "object-extension" || i.slot === "theme") return i;
        const entry = byUrl.get(i.url);
        return i.slot === "renderer" || (entry && (await isAvailable(entry).catch(() => false))) ? i : undefined;
      }),
  );
  return out.filter((item) => item !== undefined);
}

async function workspaceItems(
  entries: () => EntryItem[],
  contributions: (items: EntryItem[]) => UiContribution[],
  isAvailable: (item: EntryItem) => Promise<boolean>,
  sync: (items: UiContribution[]) => unknown,
  production: boolean,
) {
  const list = entries();
  const all = contributions(list);
  const available = await resolveWorkspaceItems(list, all, isAvailable);
  if (!production) return (sync(all), available);
  // Runtime fallbacks acquire a content hash only after their first build.
  const resolved = contributions(entries());
  const keys = new Set(available.map(pre.contributionKey));
  sync(resolved);
  return resolved.filter((item) => keys.has(pre.contributionKey(item)));
}

export function uiAssets(
  read: ModuleSource,
  platformStyles: readonly string[] = [],
  prebuilt?: PrebuiltUiAssets,
  inputStamp?: InputStamp,
  subscribeAccess?: (listener: () => void) => () => void,
  subscribePlugins?: (listener: () => void) => () => void,
) {
  const store = createBundleStore(inputStamp);
  const { entries, prepare, refresh, checkFor } = createTracker(read, store, prebuilt, Boolean(inputStamp));
  const { hasAsset, asset, readAsset, isAvailable } = createLookup(entries, checkFor, store, prebuilt);
  const production = Boolean(prebuilt && !inputStamp);
  const contributions = (list: readonly EntryItem[]) => toList(list, production);
  const prepareList = () => prepare().then(contributions);
  const { sync, ...pubEvents } = createUiEventHub(
    () => contributions(entries()),
    refresh,
    prepareList,
    subscribeAccess,
    subscribePlugins,
    inputStamp ? () => store.refresh() : undefined,
  );
  const css = cssProvider(entries, platformStyles, store, prebuilt, checkFor);
  return {
    list: () => {
      const items = contributions(entries());
      return (sync(items), items);
    },
    workspaceItems: () => workspaceItems(entries, contributions, isAvailable, sync, production),
    css,
    hasAsset,
    asset,
    readAsset,
    ...pubEvents,
  };
}

function cssProvider(
  entries: () => EntryItem[],
  platformStyles: readonly string[],
  store: BundleStore,
  prebuilt: PrebuiltUiAssets | undefined,
  checkFor: (i: EntryItem) => pre.PrebuiltCheck,
) {
  let last: EntryItem[] = [];
  return createThemeCssProvider(
    () => (last = entries()).map((item) => item.css),
    async (mods) => [
      ...platformStyles,
      ...(await Promise.all(
        last.filter((e) => mods.includes(e.css)).flatMap((i) => styleSources(i, store, prebuilt, checkFor(i))),
      )),
    ],
  );
}
