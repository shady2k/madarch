import type { UiModule } from "@madarch/contract-ui";

export interface PrebuiltUiAssets {
  readonly shell: string;
  readonly platformRuntime: string;
  readonly localization: string;
  readonly modules: readonly string[];
  readonly byKey: Readonly<Record<string, number>>;
  readonly styles: Readonly<Record<string, string>>;
}

export function jsBlob(code: string): Blob {
  return new Blob([code], { type: "text/javascript; charset=utf-8" });
}

function uiModuleKey(mod: UiModule): string | undefined {
  if (mod.slot === "component") return `component:${mod.componentId}`;
  if (mod.slot === "renderer") return `renderer:${mod.formats.join(",")}`;
  if (mod.slot === "page") return `page:${mod.pageId}`;
  return undefined;
}

export function prebuiltModule(prebuilt: PrebuiltUiAssets | undefined, mod: UiModule): string | undefined {
  if (!prebuilt) return undefined;
  const key = uiModuleKey(mod);
  if (!key || !Object.hasOwn(prebuilt.byKey, key)) return undefined;
  const index = prebuilt.byKey[key];
  return index === undefined ? undefined : prebuilt.modules[index];
}

export function prebuiltStyle(prebuilt: PrebuiltUiAssets | undefined, mod: UiModule): string | undefined {
  if (!prebuilt) return undefined;
  const key = uiModuleKey(mod);
  if (!key || !Object.hasOwn(prebuilt.styles, key)) return undefined;
  return prebuilt.styles[key];
}
