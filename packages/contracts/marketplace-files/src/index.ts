import type { ServiceToken } from "@madarch/plugin-api";

export interface MarketplaceFiles {
  exists(file: string): boolean;
  readJson(file: string): unknown;
  writeJson(file: string, value: unknown): void;
  listDirs(dir: string): readonly string[];
  join(...parts: string[]): string;
  localPath(url: string): string;
}

export const marketplaceFiles: ServiceToken<MarketplaceFiles> = {
  name: "marketplace.files",
  version: "1.0.0",
};
