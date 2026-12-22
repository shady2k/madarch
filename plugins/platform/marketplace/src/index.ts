import { marketplaceCatalog, type CatalogSnapshot, type MarketplaceCatalog } from "@madarch/contract-marketplace";
import {
  marketplaceFiles,
  type MarketplaceFiles,
  type MarketplaceSourceRecord,
} from "@madarch/contract-marketplace-files";
import { network, type NetworkGateway } from "@madarch/contract-network";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider } from "@madarch/contract-operations";
import { readBuiltinCatalog } from "./catalog.ts";
import { addSourceOp, collectCatalog, listOp, type MarketplaceOptions } from "./operations.ts";

export { readBuiltinCatalog } from "./catalog.ts";

export const marketplaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.marketplace",
  version: "1.0.0",
};

function marketplaceService(
  sources: MarketplaceSourceRecord[],
  files: () => MarketplaceFiles,
  readBuiltin: (service: MarketplaceFiles) => CatalogSnapshot,
  gateway: () => NetworkGateway,
): MarketplaceCatalog {
  return {
    catalog: async (signal) => {
      const current = files();
      const previous = [...sources];
      const snapshot = await collectCatalog(current, readBuiltin(current), previous, signal, gateway());
      if (files() !== current) throw new Error("Marketplace files storage changed. Retry the request.");
      if (previous.length !== sources.length || previous.some((item, i) => item !== sources[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      return snapshot;
    },
    builtin: () => readBuiltin(files()),
  };
}

export function createMarketplace(options: MarketplaceOptions) {
  const plugin: Plugin = {
    manifest: {
      id: "marketplace",
      description: "Built-in and external plugin and template catalog",
      requires: [network.name, marketplaceFiles.name],
      provides: [marketplaceOperations.name, marketplaceCatalog.name],
    },
    setup(ctx) {
      const files = () => {
        const service = ctx.get(marketplaceFiles);
        if (!service) throw new Error("Marketplace files storage unavailable");
        return service;
      };
      const active = files();
      const sources = [...active.readSources(options.sourcesFile)];
      for (const extra of options.initialSources ?? [])
        if (!sources.some((item) => item.id === extra.id)) sources.push(extra);
      let builtin: CatalogSnapshot | undefined;
      const readBuiltin = (service: MarketplaceFiles): CatalogSnapshot =>
        (builtin ??= options.builtin ?? readBuiltinCatalog(options.pluginsRoot, service));
      const gateway = (): NetworkGateway => {
        const service = ctx.get(network);
        if (!service) throw new Error("Missing network gateway");
        return service;
      };
      ctx.provide(marketplaceCatalog, marketplaceService(sources, files, readBuiltin, gateway));
      const operations = [
        listOp(sources, gateway, files, readBuiltin),
        addSourceOp(options, sources, gateway, files, readBuiltin),
      ];
      ctx.provide(marketplaceOperations, Object.freeze({ owner: "marketplace", prefix: "marketplace", operations }));
    },
  };
  return { plugin };
}
