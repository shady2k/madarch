import type { IdentifiedUiModule } from "./unique-extensions.ts";
export type { IdentifiedUiModule } from "./unique-extensions.ts";
import { uniqueExtensions } from "./unique-extensions.ts";
import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { rendererKey, rendererMetadata } from "./renderer-metadata.ts";
export type UiSlotValue = { readonly owner: string; readonly value: UiModule | readonly UiModule[] | undefined };
export type PrebuiltCheck = { readonly contentHash?: string; readonly invalidated?: ReadonlySet<string> };
export type TrackedSlot = {
  readonly gen: number;
  readonly fp: string;
  readonly hash: string;
  readonly mod: UiModule;
  readonly css: UiModule;
  readonly rendersKey: string;
};
export type PrebuiltModuleRef = {
  readonly index: number;
  readonly slot: UiModule["slot"];
  readonly id: string;
  readonly entry?: string;
  readonly version?: string;
  readonly hash?: string;
};
export type PrebuiltUiAssets = {
  readonly shell: string;
  readonly platformRuntime: string;
  readonly localization: string;
  readonly modules: readonly string[];
  readonly byKey: Readonly<Record<string, PrebuiltModuleRef>>;
  readonly styles: Readonly<Record<string, string>>;
};
const VERSION_RE = /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const contentHash = (code: string): string =>
  new Bun.CryptoHasher("sha256").update(code).digest("hex").slice(0, 12);
export const slotPathId = (item: IdentifiedUiModule): string =>
  contentHash(`${item.key}\0${item.module.slot}\0${uiModuleId(item.module)}`);
export const combinedCssFingerprint = (fps: readonly string[]): string => contentHash(fps.join("\0"));
export function nativeEntryPath(entry: string): string {
  try {
    return decodeURIComponent(entry);
  } catch {
    return entry;
  }
}
export const EMPTY_PAGE_SOURCE = "export default undefined;\n";
export const EMPTY_PAGE_HASH = contentHash(EMPTY_PAGE_SOURCE);
export const jsBlob = (code: string): Blob => new Blob([code], { type: "text/javascript; charset=utf-8" });
export function uiModuleId(mod: UiModule): string {
  if (mod.slot === "object-extension") return mod.extensionId;
  if (mod.slot === "component") return mod.componentId;
  if (mod.slot === "renderer") return mod.formats.join(",");
  if (mod.slot === "page") return mod.pageId;
  return mod.themeId;
}
const isUiSlotValue = (item: unknown): item is UiSlotValue =>
  typeof item === "object" && item !== null && !Array.isArray(item) && "owner" in item && "value" in item;
function assertUniqueComponents(modules: readonly UiModule[]): void {
  const seen = new Set<string>();
  for (const mod of modules) {
    if (mod.slot !== "component") continue;
    if (seen.has(mod.componentId)) throw new Error(`Duplicate UI componentId: ${mod.componentId}`);
    seen.add(mod.componentId);
  }
}
export function flattenSlotEntries(
  items: readonly (UiSlotValue | UiModule | readonly UiModule[] | undefined)[],
): IdentifiedUiModule[] {
  const out: IdentifiedUiModule[] = [];
  let anon = 0;
  for (const entry of items) {
    if (!entry) continue;
    const owner = isUiSlotValue(entry) ? entry.owner : undefined;
    const raw = isUiSlotValue(entry) ? entry.value : entry;
    const list = !raw ? [] : Array.isArray(raw) ? (raw as readonly UiModule[]) : [raw as UiModule];
    list.forEach((module, i) => {
      const key = owner !== undefined ? `${owner}:${String(i)}` : `anon:${String(anon++)}`;
      if (VERSION_RE.test(module.version)) out.push({ key, module });
    });
  }
  assertUniqueComponents(out.map((item) => item.module));
  return uniqueExtensions(out);
}
type Hasher = { update(data: string): unknown };
function hashThemeParts(hasher: Hasher, mod: Extract<UiModule, { readonly slot: "theme" }>): void {
  hasher.update(mod.css ?? "");
  for (const [k, v] of Object.entries(mod.stylesheets ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    hasher.update(`\0s:${k}=${v}`);
  for (const [k, b] of Object.entries(mod.fonts ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    hasher.update(`\0f:${k}:${String(b.size)}`);
  if (mod.entry) hasher.update(`\0e:${nativeEntryPath(mod.entry)}`);
}
function hashNonThemeParts(hasher: Hasher, mod: Exclude<UiModule, { readonly slot: "theme" }>): void {
  if (mod.slot === "object-extension") {
    hasher.update(JSON.stringify(mod.extension));
    return;
  }
  if (mod.slot === "page") hasher.update(JSON.stringify(mod.page));
  const metadata = mod.slot === "component" && rendererMetadata(mod);
  if (metadata) hasher.update(JSON.stringify(metadata.renders));
  if (mod.slot !== "renderer" && mod.framework) hasher.update(`\0fw:${mod.framework}`);
  hasher.update(`\0e:${mod.entry ? nativeEntryPath(mod.entry) : ""}`);
}
function moduleFingerprint(item: IdentifiedUiModule, hash = "", generation = 0): string {
  const { module: mod } = item;
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`${item.key}\0${mod.slot}\0${uiModuleId(mod)}\0${mod.version}\0c:${hash}\0g:${String(generation)}\0`);
  if (mod.slot === "theme") hashThemeParts(hasher, mod);
  else hashNonThemeParts(hasher, mod);
  return hasher.digest("hex").slice(0, 12);
}
export function contributionKey(item: UiContribution): string {
  const id =
    item.slot === "object-extension"
      ? item.extensionId
      : (item.componentId ?? item.pageId ?? item.themeId ?? item.formats?.join(",") ?? "");
  return `${item.slot}:${id}`;
}
export const isBunfsPath = (p: string): boolean => p.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(p);
const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p;
const sameCompiledEntry = (ref: string, entry?: string): boolean =>
  entry !== undefined && isBunfsPath(entry) && !isBunfsPath(ref) && fileName(ref) === fileName(entry);
function matchesEntryAndHash(ref: PrebuiltModuleRef, mod: UiModule, hash?: string): boolean {
  const entry = mod.entry ? nativeEntryPath(mod.entry) : undefined;
  if (ref.entry !== undefined && ref.entry !== entry && !sameCompiledEntry(ref.entry, entry)) return false;
  return ref.hash === undefined || hash === undefined || ref.hash === hash;
}
function matchesMeta(ref: PrebuiltModuleRef, mod: UiModule, hash?: string): boolean {
  if (ref.slot !== mod.slot || ref.id !== uiModuleId(mod)) return false;
  if (ref.version !== undefined && ref.version !== mod.version) return false;
  return matchesEntryAndHash(ref, mod, hash);
}
function lookupRef(prebuilt: PrebuiltUiAssets | undefined, key: string): PrebuiltModuleRef | undefined {
  if (!prebuilt || !Object.hasOwn(prebuilt.byKey, key)) return undefined;
  const ref = prebuilt.byKey[key];
  return ref && prebuilt.modules[ref.index] !== undefined ? ref : undefined;
}
function prebuiltRef(
  prebuilt: PrebuiltUiAssets | undefined,
  item: IdentifiedUiModule,
  check?: PrebuiltCheck,
): PrebuiltModuleRef | undefined {
  if (check?.invalidated?.has(item.key)) return undefined;
  const ref = lookupRef(prebuilt, item.key);
  return ref && matchesMeta(ref, item.module, check?.contentHash) ? ref : undefined;
}
export const hasPrebuiltRef = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck): boolean =>
  prebuiltRef(p, i, c) !== undefined;
export const prebuiltModuleIndex = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck) =>
  prebuiltRef(p, i, c)?.index;
export const prebuiltStyle = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck) =>
  p && hasPrebuiltRef(p, i, c) && Object.hasOwn(p.styles, i.key) ? p.styles[i.key] : undefined;
const hasBundleChange = (prev: TrackedSlot, mod: UiModule, nextHash: string): boolean =>
  prev.mod !== mod || Boolean(prev.hash && prev.hash !== nextHash);
export function trackModuleChange(prev: TrackedSlot | undefined, item: IdentifiedUiModule, hash: string) {
  const rendersKey = rendererKey(item.module);
  if (!prev) {
    return {
      next: { gen: 0, fp: moduleFingerprint(item, hash, 0), hash, mod: item.module, css: item.module, rendersKey },
      invalidateBundle: false,
    };
  }
  const nextHash = hash || prev.hash;
  const invalidateBundle = hasBundleChange(prev, item.module, nextHash);
  const rendersChanged = prev.rendersKey !== rendersKey;
  if (!invalidateBundle && !rendersChanged) return { next: { ...prev, hash: nextHash }, invalidateBundle };
  const gen = prev.gen + Number(prev.mod !== item.module || rendersChanged);
  const fp = moduleFingerprint(item, nextHash, gen);
  return {
    next: { gen, fp, hash: nextHash, mod: item.module, css: { ...item.module } as UiModule, rendersKey },
    invalidateBundle,
  };
}
export function createPrebuiltBlobCache(prebuilt: PrebuiltUiAssets | undefined): (index: number) => Blob {
  const cache = new Map<number, Blob>();
  return (index: number): Blob => {
    const existing = cache.get(index);
    if (existing) return existing;
    const blob = jsBlob(prebuilt?.modules[index] ?? "");
    cache.set(index, blob);
    return blob;
  };
}
