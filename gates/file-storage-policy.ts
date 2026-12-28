const WS = "plugins/platform/workspace";
const MP = "plugins/platform/marketplace";
const WSC = "packages/contracts/workspace-state";
const MPC = "packages/contracts/marketplace-files";
const WSP = "plugins/storage/workspace";
const MPS = "plugins/storage/marketplace";
const MARKET = "packages/contracts/marketplace";
const NET = "packages/contracts/network";
const TO = { typeOnlyInternal: true };

export function fileStoragePluginSpecs(api: string, co: string) {
  return [
    [
      WSC,
      "@madarch/contract-workspace-state",
      "RawWorkspaceRecord,WorkspaceDiskState,WorkspaceStateStore,WorkspaceNavigation,WorkspaceNavigationView,parseNavigation,workspaceState",
      api,
      {},
      TO,
    ],
    [
      MPC,
      "@madarch/contract-marketplace-files",
      "MarketplaceFiles,MarketplacePackage,MarketplaceSourceRecord,marketplaceFiles",
      api,
      {},
      TO,
    ],
    [
      WSP,
      "@madarch/plugin-workspace-storage",
      "createPostgresWorkspaceStorage,createWorkspaceSettings,createWorkspaceStorage,migrateWorkspaceSettings,readOptionalWorkspaceSettings,readWorkspaceSettings,updateWorkspaceSettings",
      `${api},${WSC},packages/contracts/storage`,
    ],
    [MPS, "@madarch/plugin-marketplace-storage", "createMarketplaceStorage", `${api},${MPC}`],
    [WS, "@madarch/plugin-workspace", "createWorkspace,workspaceOperations", `${api},${co},${MARKET},${WSC}`],
    [
      MP,
      "@madarch/plugin-marketplace",
      "createMarketplace,marketplaceOperations,readBuiltinCatalog",
      `${api},${co},${MARKET},${NET},${MPC}`,
    ],
  ] as const;
}
