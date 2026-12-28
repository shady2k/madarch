import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const workspaceSettingsUi: UiToken = { name: "ui.workspace-settings", version: "1.0.0" };

export function createWorkspaceSettings() {
  return uiPlugin(workspaceSettingsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.workspace-settings",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
