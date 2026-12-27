import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const entityWorkspaceUi: UiToken = { name: "ui.entity-workspace", version: "1.0.0" };

export function createEntityWorkspace() {
  return uiPlugin(entityWorkspaceUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.entity-workspace",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
