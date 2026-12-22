import path from "node:path";
import type { CatalogSnapshot } from "@madarch/contract-marketplace";
import { createMarketplace } from "@madarch/plugin-marketplace";

export function builtinCatalogOption(): { readonly builtin?: CatalogSnapshot } {
  if (Bun.main !== "") return {};
  const pluginsRoot = path.resolve(import.meta.dirname, "../../../plugins");
  return { builtin: createMarketplace({ pluginsRoot }).builtin() };
}
