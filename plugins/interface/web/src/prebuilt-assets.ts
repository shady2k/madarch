import type { UiModule } from "@madarch/contract-ui";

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
}

export interface PrebuiltUiAssets {
  readonly shell: string;
  readonly platformRuntime: string;
  readonly localization: string;
  readonly modules: readonly string[];
  readonly byKey: Readonly<Record<string, PrebuiltModuleRef>>;
  readonly styles: Readonly<Record<string, string>>;
}

const VERSION_RE = /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function nativeEntryPath(entry: string): string {
  try {
    return decodeURIComponent(entry);
  } catch {
    return entry;
  }
}

export function jsBlob(code: string): Blob {
  return new Blob([code], { type: "text/javascript; charset=utf-8" });
}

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

function prebuiltRef(prebuilt: PrebuiltUiAssets | undefined, item: IdentifiedUiModule): PrebuiltModuleRef | undefined {
  if (!prebuilt || !Object.hasOwn(prebuilt.byKey, item.key)) return undefined;
  const ref = prebuilt.byKey[item.key];
  if (!ref || ref.slot !== item.module.slot || ref.id !== uiModuleId(item.module)) return undefined;
  return prebuilt.modules[ref.index] === undefined ? undefined : ref;
}

export function hasPrebuiltRef(prebuilt: PrebuiltUiAssets | undefined, item: IdentifiedUiModule): boolean {
  return prebuiltRef(prebuilt, item) !== undefined;
}

export function prebuiltModuleIndex(
  prebuilt: PrebuiltUiAssets | undefined,
  item: IdentifiedUiModule,
): number | undefined {
  return prebuiltRef(prebuilt, item)?.index;
}

export function prebuiltStyle(prebuilt: PrebuiltUiAssets | undefined, item: IdentifiedUiModule): string | undefined {
  if (!prebuilt || !hasPrebuiltRef(prebuilt, item) || !Object.hasOwn(prebuilt.styles, item.key)) return undefined;
  return prebuilt.styles[item.key];
}

export function createPrebuiltBlobCache(prebuilt: PrebuiltUiAssets | undefined): (index: number) => Blob {
  const cache = new Map<number, Blob>();
  return (index: number): Blob => {
    let blob = cache.get(index);
    if (!blob) {
      blob = jsBlob(prebuilt?.modules[index] ?? "");
      cache.set(index, blob);
    }
    return blob;
  };
}
