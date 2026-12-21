import type { UiContribution, UiModule } from "@madarch/contract-ui";
import { PLATFORM_MODULES } from "./platform.ts";
import { jsBlob, prebuiltModule, prebuiltStyle, type PrebuiltUiAssets } from "./prebuilt-assets.ts";
export type { PrebuiltUiAssets };
import { createThemeCssProvider, readThemeAsset } from "./theme-assets.ts";

type ModuleSource = () => readonly (UiModule | readonly UiModule[] | undefined)[];
const THEME_ASSET_PREFIX = "/ui/theme/";

export async function bundle(entry: string): Promise<Blob> {
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: true,
    throw: true,
    define: { "process.env.NODE_ENV": '"production"' },
    external: [...PLATFORM_MODULES],
  });
  const javascript = outputs[0];
  if (!javascript) throw new Error("Web bundle is missing");
  return javascript;
}

const EMPTY_PAGE_MODULE = "export default undefined;\n";

function assertUniqueComponents(modules: readonly UiModule[]): void {
  const seen = new Set<string>();
  for (const mod of modules) {
    if (mod.slot !== "component") continue;
    if (seen.has(mod.componentId)) throw new Error(`Duplicate UI componentId: ${mod.componentId}`);
    seen.add(mod.componentId);
  }
}

function flattenModules(read: ModuleSource): UiModule[] {
  const out: UiModule[] = [];
  for (const item of read()) {
    if (!item) continue;
    if (Array.isArray(item)) out.push(...(item as readonly UiModule[]));
    else out.push(item as UiModule);
  }
  const valid = out.filter(({ version }) => /^1\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version));
  assertUniqueComponents(valid);
  return valid;
}

function addOnce(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function componentContribution(
  module: Extract<UiModule, { readonly slot: "component" }>,
  url: string,
  seen: Set<string>,
): UiContribution[] {
  if (!addOnce(seen, `component:${module.componentId}`)) return [];
  return [
    {
      slot: module.slot,
      version: module.version,
      url,
      componentId: module.componentId,
      ...(module.framework ? { framework: module.framework } : {}),
    },
  ];
}

function pageContribution(
  module: Extract<UiModule, { readonly slot: "page" }>,
  url: string,
  seen: Set<string>,
): UiContribution[] {
  if (!addOnce(seen, `page:${module.pageId}`)) return [];
  return [
    {
      slot: module.slot,
      version: module.version,
      url,
      pageId: module.pageId,
      page: module.page,
      ...(module.framework ? { framework: module.framework } : {}),
    },
  ];
}

function toContribution(module: UiModule, url: string, seen: Set<string>): UiContribution[] {
  if (module.slot === "theme") {
    return addOnce(seen, "theme")
      ? [{ slot: module.slot, version: module.version, url: "/web.css", themeId: module.themeId }]
      : [];
  }
  if (module.slot === "renderer") {
    const formats = module.formats.filter((format) => addOnce(seen, `format:${format}`));
    return formats.length ? [{ slot: module.slot, version: module.version, url, formats }] : [];
  }
  if (module.slot === "component") return componentContribution(module, url, seen);
  return pageContribution(module, url, seen);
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

async function bundleStyleSource(entry: string): Promise<string> {
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: false,
    throw: true,
    packages: "external",
  });
  return outputs[0]?.text() ?? "";
}

function styleSources(
  mod: UiModule,
  load: (entry: string) => Promise<Blob>,
  prebuilt?: PrebuiltUiAssets,
): Promise<string>[] {
  if (mod.slot === "theme") return [];
  if (mod.slot === "renderer") {
    const pre = prebuiltStyle(prebuilt, mod);
    if (pre !== undefined) return [Promise.resolve(pre)];
    return mod.entry ? [bundleStyleSource(mod.entry).catch(() => "")] : [];
  }
  const pre = prebuiltModule(prebuilt, mod);
  const sources =
    pre !== undefined ? [Promise.resolve(pre)] : mod.entry ? [load(mod.entry).then((file) => file.text())] : [];
  if (mod.slot === "page") sources.push(Promise.resolve(JSON.stringify(mod.page)));
  return sources;
}

export function uiAssets(read: ModuleSource, platformStyles: readonly string[] = [], prebuilt?: PrebuiltUiAssets) {
  const load = cachedBundles();
  const flatRead = () => flattenModules(read);
  const themeCss = createThemeCssProvider(flatRead, async (modules) => [
    ...platformStyles,
    ...(await Promise.all(modules.flatMap((mod) => styleSources(mod, load, prebuilt)))),
  ]);
  const entries = () => flatRead().map((module, index) => ({ module, url: `/ui/${String(index)}.js` }));
  return {
    list(): UiContribution[] {
      const seen = new Set<string>();
      return entries().flatMap(({ module, url }) => toContribution(module, url, seen));
    },
    css: themeCss,
    async asset(path: string): Promise<Blob | undefined> {
      if (path.startsWith(THEME_ASSET_PREFIX)) return readThemeAsset(flatRead(), path.slice(THEME_ASSET_PREFIX.length));
      const found = entries().find(({ url }) => path === url)?.module;
      if (!found || found.slot === "theme") return undefined;
      const pre = prebuiltModule(prebuilt, found);
      if (pre !== undefined) return jsBlob(pre);
      if (!found.entry) return jsBlob(EMPTY_PAGE_MODULE);
      return load(found.entry);
    },
  };
}
