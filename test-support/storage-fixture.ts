import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { workspaceOperations } from "../plugins/platform/workspace/src/index.ts";

export const workspaceSlotGrants = {
  "workspace-storage": { read: [], provide: [workspaceState] },
  workspace: {
    read: [marketplaceCatalog, workspaceState],
    provide: [workspaceOperations],
  },
};
