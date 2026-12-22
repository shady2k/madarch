import { workspaceState, type WorkspaceStateStore } from "@madarch/contract-workspace-state";
import type { Plugin } from "@madarch/plugin-api";
import { writeLocked } from "./lock.ts";
import { readState, writeState } from "./state.ts";

const DEFAULT_STALE_LOCK_MS = 30_000;

export function createWorkspaceStorage(staleMs = DEFAULT_STALE_LOCK_MS) {
  const storage: WorkspaceStateStore = {
    read: (file) => readState(file),
    transact: (file, change) =>
      writeLocked(
        file,
        () => {
          const state = readState(file);
          const result = change(state);
          writeState(file, state);
          return result;
        },
        staleMs,
      ),
  };
  const plugin: Plugin = {
    manifest: {
      id: "workspace-storage",
      description: "Workspace JSON state file storage",
      requires: [],
      provides: [workspaceState.name],
    },
    setup(ctx) {
      ctx.provide(workspaceState, storage);
    },
  };
  return { plugin, storage };
}
