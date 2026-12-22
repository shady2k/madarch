import fs from "node:fs";
import path from "node:path";
import type { WorkspaceDiskState } from "@madarch/contract-workspace-state";

export function readState(file: string): WorkspaceDiskState {
  if (!fs.existsSync(file)) return { lastWorkspaceId: null, workspaces: [] };
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<WorkspaceDiskState>;
  const workspaces = Array.isArray(raw.workspaces) ? raw.workspaces : [];
  return { lastWorkspaceId: typeof raw.lastWorkspaceId === "string" ? raw.lastWorkspaceId : null, workspaces };
}

export function writeState(file: string, state: WorkspaceDiskState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}
