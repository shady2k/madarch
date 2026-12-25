import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const workspaceNavigationUi: UiToken = { name: "ui.workspace-navigation", version: "1.0.0" };

export function createWorkspaceNavigation() {
  return uiPlugin(workspaceNavigationUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.workspace-navigation",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
