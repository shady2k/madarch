import type { UiContribution, UiModule } from "@madarch/contract-ui";

export async function bundle(entry: string): Promise<Blob> {
  const { outputs } = await Bun.build({ entrypoints: [entry], target: "browser", minify: true, throw: true });
  const javascript = outputs[0];
  if (!javascript) throw new Error("Web bundle is missing");
  return javascript;
}

export function uiAssets(read: () => readonly (UiModule | undefined)[]) {
  const cache = new Map<string, Promise<Blob>>();
  const entries = () => read().flatMap((module, index) => (module ? [{ module, url: `/ui/${String(index)}.js` }] : []));
  return {
    list(): UiContribution[] {
      const slots = new Set<string>();
      return entries().flatMap<UiContribution>(({ module, url }) => {
        const slot = module.slot;
        if (slot === "renderer.v1") {
          const formats = module.formats.filter((format) => !slots.has(`format:${format}`));
          for (const format of formats) slots.add(`format:${format}`);
          return formats.length ? [{ slot, url, formats }] : [];
        }
        if (slots.has(slot)) return [];
        slots.add(slot);
        return [{ slot, url }];
      });
    },
    async asset(path: string): Promise<Blob | undefined> {
      const entry = entries().find(({ url }) => path === url)?.module.entry;
      if (!entry) return undefined;
      let built = cache.get(entry);
      if (!built) {
        built = bundle(entry).catch((error: unknown) => {
          cache.delete(entry);
          throw error;
        });
        cache.set(entry, built);
      }
      return built;
    },
  };
}
