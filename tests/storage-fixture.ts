import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { marketplaceFiles } from "../packages/contracts/marketplace-files/src/index.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import { workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";

export function storageFixture() {
  const workspaceStorage = createWorkspaceStorage();
  const marketplaceStorage = createMarketplaceStorage();
  const marketplace = createMarketplace({
    pluginsRoot: "",
    files: marketplaceStorage.storage,
    builtin: { templates: [], plugins: [] },
  });
  return {
    workspaceStorage,
    marketplaceStorage,
    workspaceState: workspaceStorage.storage,
    marketplaceFiles: marketplaceStorage.storage,
    marketplacePlugin: marketplace.plugin,
    plugins: [workspaceStorage.plugin, marketplaceStorage.plugin],
  };
}

export const storageGrants = {
  "workspace-storage": { read: [], provide: [workspaceState.name] },
  "marketplace-storage": { read: [], provide: [marketplaceFiles.name] },
};

export const workspaceGrant = {
  read: [marketplaceCatalog.name, workspaceState.name],
  provide: [workspaceOperations.name],
};

export const marketplaceGrant = {
  read: ["network", marketplaceFiles.name],
  provide: [marketplaceOperations.name, marketplaceCatalog.name],
};

export const workspaceSlotGrants = {
  "workspace-storage": { read: [], provide: [workspaceState.name] },
  workspace: workspaceGrant,
};
