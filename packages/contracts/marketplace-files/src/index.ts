import type { ServiceToken } from "@madarch/plugin-api";

export interface MarketplaceSourceRecord {
  readonly id: string;
  readonly url: string;
  readonly label: string;
}

export type MarketplaceJson = null | boolean | number | string | readonly MarketplaceJson[] | MarketplaceJsonObject;
export interface MarketplaceJsonObject {
  readonly [key: string]: MarketplaceJson;
}

export interface MarketplacePackage {
  readonly category: string;
  readonly dirName: string;
  readonly manifest: MarketplaceJson;
  readonly locales?: MarketplaceJsonObject;
}

export interface MarketplaceFiles {
  readSources(file: string | undefined): readonly MarketplaceSourceRecord[];
  writeSources(file: string | undefined, sources: readonly MarketplaceSourceRecord[]): void;
  readPackages(pluginsRoot: string): readonly MarketplacePackage[];
  readLocalIndex(url: string): unknown;
}

export const marketplaceFiles: ServiceToken<MarketplaceFiles> = {
  name: "marketplace.files",
  version: "1.0.0",
};
