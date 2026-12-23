import type { ServiceToken } from "@madarch/plugin-api";

export interface CatalogItem {
  readonly id: string;
  readonly packageName: string;
  readonly title: string;
  readonly description: string;
  readonly kind: "template" | "plugin";
  readonly category: string;
  readonly source: string;
  readonly builtin: boolean;
  readonly plugins?: readonly string[];
  readonly requires?: readonly string[];
}

export interface CatalogSnapshot {
  readonly templates: readonly CatalogItem[];
  readonly plugins: readonly CatalogItem[];
}

export interface MarketplaceCatalog {
  catalog(signal: AbortSignal): Promise<CatalogSnapshot>;
  builtin(): CatalogSnapshot;
}

export const marketplaceCatalog: ServiceToken<MarketplaceCatalog> = {
  name: "marketplace.catalog",
  version: "1.0.0",
  contract: { requiredMethods: ["catalog", "builtin"], controls: { catalog: { 0: "signal" } } },
};
