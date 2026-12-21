import type { UiContribution, UiModule } from "@madarch/contract-ui";

export interface UiSlotValue {
  readonly owner: string;
  readonly value: UiModule | readonly UiModule[] | undefined;
}

export interface IdentifiedUiModule {
  readonly key: string;
  readonly module: UiModule;
}

export interface PrebuiltModuleRef {
  readonly index: number;
  readonly slot: UiModule["slot"];
  readonly id: string;
  readonly entry?: string;
  readonly version?: string;
  readonly hash?: string;
}

export interface PrebuiltUiAssets {
  readonly shell: string;
  readonly platformRuntime: string;
  readonly localization: string;
  readonly modules: readonly string[];
  readonly byKey: Readonly<Record<string, PrebuiltModuleRef>>;
  readonly styles: Readonly<Record<string, string>>;
}

export interface PrebuiltCheck {
  readonly fingerprint?: string;
  readonly invalidated?: ReadonlySet<string>;
}

const VERSION_RE = /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function nativeEntryPath(entry: string): string {
  try {
    return decodeURIComponent(entry);
  } catch {
    return entry;
  }
}

export const jsBlob = (code: string): Blob => new Blob([code], { type: "text/javascript; charset=utf-8" });

export function uiModuleId(mod: UiModule): string {
  if (mod.slot === "component") return mod.componentId;
  if (mod.slot === "renderer") return mod.formats.join(",");
  if (mod.slot === "page") return mod.pageId;
  return mod.themeId;
}

function isUiSlotValue(item: unknown): item is UiSlotValue {
  return typeof item === "object" && item !== null && !Array.isArray(item) && "owner" in item && "value" in item;
}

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
  return out;
}

interface Hasher {
  update(data: string): unknown;
}

function hashThemeParts(hasher: Hasher, mod: Extract<UiModule, { readonly slot: "theme" }>): void {
  hasher.update(mod.css ?? "");
  for (const [k, v] of Object.entries(mod.stylesheets ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    hasher.update(`\0s:${k}=${v}`);
  for (const [k, b] of Object.entries(mod.fonts ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    hasher.update(`\0f:${k}:${String(b.size)}`);
}

function hashNonThemeParts(hasher: Hasher, mod: Exclude<UiModule, { readonly slot: "theme" }>): void {
  if (mod.slot === "page") hasher.update(JSON.stringify(mod.page));
  if (mod.slot !== "renderer" && mod.framework) hasher.update(`\0fw:${mod.framework}`);
  hasher.update(`\0e:${mod.entry ? nativeEntryPath(mod.entry) : ""}`);
}

export function moduleFingerprint(item: IdentifiedUiModule, generation = 0): string {
  const { module: mod } = item;
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(`${item.key}\0${mod.slot}\0${uiModuleId(mod)}\0${mod.version}\0g:${String(generation)}\0`);
  if (mod.slot === "theme") hashThemeParts(hasher, mod);
  else hashNonThemeParts(hasher, mod);
  return hasher.digest("hex").slice(0, 12);
}

export function contributionKey(item: UiContribution): string {
  if (item.slot === "component") return `component:${item.componentId ?? ""}`;
  if (item.slot === "page") return `page:${item.pageId ?? ""}`;
  if (item.slot === "renderer") return `renderer:${(item.formats ?? []).join(",")}`;
  return `theme:${item.themeId ?? ""}`;
}

function matchesEntryAndHash(ref: PrebuiltModuleRef, mod: UiModule, fingerprint?: string): boolean {
  const entry = mod.slot !== "theme" && mod.entry ? nativeEntryPath(mod.entry) : undefined;
  if (ref.entry !== undefined && ref.entry !== entry) return false;
  return ref.hash === undefined || fingerprint === undefined || ref.hash === fingerprint;
}

function matchesMeta(ref: PrebuiltModuleRef, mod: UiModule, fingerprint?: string): boolean {
  if (ref.slot !== mod.slot || ref.id !== uiModuleId(mod)) return false;
  if (ref.version !== undefined && ref.version !== mod.version) return false;
  return matchesEntryAndHash(ref, mod, fingerprint);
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
  return ref && matchesMeta(ref, item.module, check?.fingerprint) ? ref : undefined;
}

export const hasPrebuiltRef = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck): boolean =>
  prebuiltRef(p, i, c) !== undefined;

export const prebuiltModuleIndex = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck) =>
  prebuiltRef(p, i, c)?.index;

export const prebuiltStyle = (p: PrebuiltUiAssets | undefined, i: IdentifiedUiModule, c?: PrebuiltCheck) =>
  p && hasPrebuiltRef(p, i, c) && Object.hasOwn(p.styles, i.key) ? p.styles[i.key] : undefined;

export type TrackedSlot = { readonly gen: number; readonly fp: string; readonly mod: UiModule; readonly css: UiModule };

export function trackModuleChange(prev: TrackedSlot | undefined, item: IdentifiedUiModule) {
  if (!prev)
    return { next: { gen: 0, fp: moduleFingerprint(item, 0), mod: item.module, css: item.module }, changed: false };
  const replaced = prev.mod !== item.module;
  const gen = replaced ? prev.gen + 1 : prev.gen;
  const fp = moduleFingerprint(item, gen);
  const changed = replaced || prev.fp !== fp;
  return { next: { gen, fp, mod: item.module, css: changed ? ({ ...item.module } as UiModule) : prev.css }, changed };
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
