import type { UiModule } from "@madarch/contract-ui";
import type { BundleStore } from "./bundle-store.ts";
import * as pre from "./prebuilt-assets.ts";

type ModuleSource = () => readonly (pre.UiSlotValue | UiModule | readonly UiModule[] | undefined)[];
export type EntryItem = pre.IdentifiedUiModule & {
  fp: string;
  hash: string;
  basePath: string;
  url: string;
  css: UiModule;
};

function prebuiltHash(
  item: pre.IdentifiedUiModule,
  prebuilt?: pre.PrebuiltUiAssets,
  invalidated?: ReadonlySet<string>,
): string {
  if (!prebuilt || invalidated?.has(item.key) || !pre.hasPrebuiltRef(prebuilt, item)) return "";
  return prebuilt.byKey[item.key]?.hash ?? "";
}

function resolveHash(
  item: pre.IdentifiedUiModule,
  entryPath: string | undefined,
  store: BundleStore,
  prebuilt?: pre.PrebuiltUiAssets,
  invalidated?: ReadonlySet<string>,
): string {
  if (!entryPath && item.module.slot === "page") return pre.EMPTY_PAGE_HASH;
  return (entryPath ? store.hashOf(entryPath) : undefined) ?? prebuiltHash(item, prebuilt, invalidated);
}

function moduleUrl(path: string, tracked: pre.TrackedSlot, prebuiltHash: string): string {
  return `${path}?v=${prebuiltHash && prebuiltHash === tracked.hash ? prebuiltHash : `revalidate-${tracked.fp}`}`;
}

function trackOne(
  item: pre.IdentifiedUiModule,
  seen: Map<string, pre.TrackedSlot>,
  invalidated: Set<string>,
  store: BundleStore,
  prebuilt: pre.PrebuiltUiAssets | undefined,
  warmed: ReadonlySet<UiModule> | undefined,
  immutable: boolean,
): EntryItem {
  const prev = seen.get(item.key);
  const entryPath = item.module.entry;
  if (prev && prev.mod !== item.module && entryPath && !warmed?.has(item.module)) store.invalidate(entryPath);
  const hash = resolveHash(item, entryPath, store, prebuilt, invalidated);
  const { next, invalidateBundle } = pre.trackModuleChange(prev, item, hash);
  if (invalidateBundle) invalidated.add(item.key);
  seen.set(item.key, next);
  const basePath = `/ui/${pre.slotPathId(item)}.js`;
  const url = moduleUrl(basePath, next, immutable ? hash : "");
  return { ...item, fp: next.fp, hash: next.hash, basePath, url, css: next.css };
}

function diskPaths(
  snap: readonly pre.IdentifiedUiModule[],
  keep: (i: pre.IdentifiedUiModule, e: string) => boolean = () => true,
) {
  const out = new Set<string>();
  for (const i of snap) {
    const e = i.module.entry ? pre.nativeEntryPath(i.module.entry) : undefined;
    if (e && !pre.isBunfsPath(e) && keep(i, e)) out.add(e);
  }
  return [...out];
}

async function warmSnapshot(
  read: ModuleSource,
  store: BundleStore,
  shouldWarm: (i: pre.IdentifiedUiModule, e: string, warmed: Set<UiModule>) => boolean,
) {
  const attempted = new Set<string>();
  const warmed = new Set<UiModule>();
  for (;;) {
    const snap = pre.flattenSlotEntries(read());
    const pending = diskPaths(snap, (i, e) => !attempted.has(e) && shouldWarm(i, e, warmed));
    if (!pending.length) return { snap, warmed };
    for (const e of pending) attempted.add(e);
    await Promise.all(pending.map((e) => store.load(e).catch(() => undefined)));
  }
}

export function createTracker(
  read: ModuleSource,
  store: BundleStore,
  prebuilt?: pre.PrebuiltUiAssets,
  development = false,
) {
  const seen = new Map<string, pre.TrackedSlot>();
  const invalidated = new Set<string>();
  const track = (snap: readonly pre.IdentifiedUiModule[], warmed?: ReadonlySet<UiModule>) =>
    snap.map((i) => trackOne(i, seen, invalidated, store, prebuilt, warmed, Boolean(prebuilt) && !development));
  const shouldWarm = (i: pre.IdentifiedUiModule, e: string, warmed: Set<UiModule>) => {
    const prev = seen.get(i.key);
    const replaced = prev !== undefined && prev.mod !== i.module;
    if (replaced) store.invalidate(e);
    if (!replaced && resolveHash(i, e, store, prebuilt, invalidated)) return false;
    warmed.add(i.module);
    return true;
  };
  return {
    entries: () => track(pre.flattenSlotEntries(read())),
    prepare: async () => {
      const { snap, warmed } = await warmSnapshot(read, store, shouldWarm);
      return track(snap, warmed);
    },
    refresh: () => store.refresh(diskPaths(pre.flattenSlotEntries(read()))),
    checkFor: (i: EntryItem): pre.PrebuiltCheck => ({ ...(i.hash ? { contentHash: i.hash } : {}), invalidated }),
  };
}
