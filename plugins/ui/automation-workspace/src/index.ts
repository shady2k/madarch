import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const automationWorkspaceUi: UiToken = { name: "ui.automation-workspace", version: "1.0.0" };

export function createAutomationWorkspace() {
  return uiPlugin(automationWorkspaceUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.automation-workspace",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
