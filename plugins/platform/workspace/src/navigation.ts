import type { OperationSpec } from "@madarch/contract-operations";
import {
  parseNavigation,
  workspaceNavigationOperation,
  workspaceUpdateNavigationOperation,
  type WorkspaceNavigation,
} from "@madarch/contract-workspace-state";
import { emptySchema, updateNavigationSchema } from "./workspace.operation-schemas.ts";
import type { WorkspaceStore } from "./store.ts";

export interface NavigationOptions {
  readonly store: WorkspaceStore;
  readonly navigationDefaults?: (template: string | undefined) => WorkspaceNavigation | undefined;
}

function readNavigation({ store, navigationDefaults }: NavigationOptions): OperationSpec {
  return {
    name: workspaceNavigationOperation.name,
    description: "Read the current workspace shared navigation and the personal pin scope",
    locales: { en: { title: "Read workspace navigation" }, ru: { title: "Навигация пространства" } },
    permission: "workspace.read",
    scope: "workspace",
    mode: "read",
    inputSchema: emptySchema,
    optionalInput: true,
    handler(_input, ctx) {
      ctx.signal.throwIfAborted();
      const workspace = store.get(ctx.workspaceId);
      if (!workspace) throw new Error("Workspace not found");
      return Promise.resolve({
        workspaceId: workspace.id,
        principalId: ctx.principal.id,
        navigation: workspace.navigation ?? navigationDefaults?.(workspace.template) ?? null,
      });
    },
  };
}

function writeNavigation({ store }: NavigationOptions): OperationSpec {
  return {
    name: workspaceUpdateNavigationOperation.name,
    description: "Replace the ordered pages and collection view keys in the current workspace shared menu",
    locales: { en: { title: "Update workspace navigation" }, ru: { title: "Изменение навигации пространства" } },
    permission: "workspace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: updateNavigationSchema,
    validate: (input) => {
      if (input === null || typeof input !== "object") return false;
      try {
        parseNavigation(input);
        return true;
      } catch {
        return false;
      }
    },
    inputDescription: "Object with ordered pages (page IDs) and views (operation and view key pairs)",
    inputExample: { pages: ["catalog"], views: [{ operation: "task.list", view: "board" }] },
    async handler(input, ctx) {
      ctx.signal.throwIfAborted();
      const inputNav = input as WorkspaceNavigation;
      const updated = await store.updateSettingsAsync(ctx.workspaceId, { navigation: inputNav }, ctx.signal);
      const navigation = updated.navigation ?? parseNavigation(inputNav);
      return { outcome: "committed" as const, value: navigation };
    },
  };
}

export function navigationOps(options: NavigationOptions) {
  return { read: readNavigation(options), write: writeNavigation(options) };
}
