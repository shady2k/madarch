import type { ServiceToken } from "@madarch/plugin-api";

export interface RawWorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
  readonly disabledPlugins?: readonly string[];
}

export interface WorkspaceDiskState {
  lastWorkspaceId: string | null;
  workspaces: RawWorkspaceRecord[];
}

export interface WorkspaceStateStore {
  read(file: string): WorkspaceDiskState;
  transact<T>(file: string, change: (state: WorkspaceDiskState) => T): T;
}

export const workspaceState: ServiceToken<WorkspaceStateStore> = {
  name: "workspace.state",
  version: "1.0.0",
};
