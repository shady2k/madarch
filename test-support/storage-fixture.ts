import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { workspaceOperations } from "../plugins/platform/workspace/src/index.ts";

export const workspaceSlotGrants = {
  "workspace-storage": { read: [], provide: [workspaceState.name] },
  workspace: {
    read: [marketplaceCatalog.name, workspaceState.name],
    provide: [workspaceOperations.name],
  },
};
