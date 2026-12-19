import type { UiContribution, UiModule } from "@madarch/contract-ui";

export async function bundle(entry: string): Promise<Blob> {
  const { outputs } = await Bun.build({ entrypoints: [entry], target: "browser", minify: true, throw: true });
  const javascript = outputs[0];
  if (!javascript) throw new Error("Web bundle is missing");
  return javascript;
}

const EMPTY_PAGE_MODULE = "export default undefined;\n";

function addOnce(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function toContribution(module: UiModule, url: string, seen: Set<string>): UiContribution[] {
  if (module.slot === "renderer.v1") {
    const formats = module.formats.filter((format) => addOnce(seen, `format:${format}`));
    return formats.length ? [{ slot: module.slot, url, formats }] : [];
  }
  if (module.slot === "component.v1") {
    return addOnce(seen, `component:${module.componentId}`)
      ? [{ slot: module.slot, url, componentId: module.componentId }]
      : [];
  }
  if (module.slot === "page.v1") {
    return addOnce(seen, `page:${module.pageId}`)
      ? [{ slot: module.slot, url, pageId: module.pageId, page: module.page }]
      : [];
  }
  return addOnce(seen, module.slot) ? [{ slot: module.slot, url }] : [];
}

export function uiAssets(read: () => readonly (UiModule | undefined)[]) {
  const cache = new Map<string, Promise<Blob>>();
  const entries = () => read().flatMap((module, index) => (module ? [{ module, url: `/ui/${String(index)}.js` }] : []));
  return {
    list(): UiContribution[] {
      const seen = new Set<string>();
      return entries().flatMap(({ module, url }) => toContribution(module, url, seen));
    },
    async asset(path: string): Promise<Blob | undefined> {
      const found = entries().find(({ url }) => path === url)?.module;
      if (!found) return undefined;
      if (!found.entry) return new Blob([EMPTY_PAGE_MODULE], { type: "text/javascript; charset=utf-8" });
      let built = cache.get(found.entry);
      if (!built) {
        built = bundle(found.entry).catch((error: unknown) => {
          cache.delete(found.entry ?? "");
          throw error;
        });
        cache.set(found.entry, built);
      }
      return built;
    },
  };
}
