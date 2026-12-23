import fs from "node:fs";
import path from "node:path";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { workspaceOperations } from "../plugins/platform/workspace/src/index.ts";

interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
}
interface DiskState {
  lastWorkspaceId: string | null;
  workspaces: WorkspaceRecord[];
}
const workspaceState: ServiceToken<{
  read(file: string): DiskState;
  transact<T>(file: string, change: (state: DiskState) => T): T;
}> = { name: "workspace.state", version: "1.0.0" };

function readState(file: string): DiskState {
  if (!fs.existsSync(file)) return { lastWorkspaceId: null, workspaces: [] };
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<DiskState>;
  return {
    lastWorkspaceId: typeof raw.lastWorkspaceId === "string" ? raw.lastWorkspaceId : null,
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
  };
}

function writeState(file: string, state: DiskState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

const workspaceStateStore = {
  read: (file: string): DiskState => readState(file),
  transact: <T>(file: string, change: (state: DiskState) => T): T => {
    const state = readState(file);
    const result = change(state);
    writeState(file, state);
    return result;
  },
};

export function storageFixture() {
  const workspacePlugin: Plugin = {
    manifest: { id: "workspace-storage", requires: [], provides: [workspaceState.name] },
    setup(ctx) {
      ctx.provide(workspaceState, workspaceStateStore);
    },
  };
  return { workspaceStorage: { plugin: workspacePlugin }, workspaceState: workspaceStateStore };
}

export const workspaceSlotGrants = {
  "workspace-storage": { read: [], provide: [workspaceState.name] },
  workspace: {
    read: [marketplaceCatalog.name, workspaceState.name],
    provide: [workspaceOperations.name],
  },
};
