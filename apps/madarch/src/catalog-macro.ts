import path from "node:path";
import { createMarketplace } from "@madarch/plugin-marketplace";

type CatalogSnapshot = ReturnType<ReturnType<typeof createMarketplace>["builtin"]>;

export function builtinCatalogOption(): { readonly builtin?: CatalogSnapshot } {
  if (Bun.main !== "") return {};
  const pluginsRoot = path.resolve(import.meta.dirname, "../../../plugins");
  return { builtin: createMarketplace({ pluginsRoot }).builtin() };
}
