import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingWorkspaceUi: UiToken = { name: "ui.reading-workspace", version: "1.0.0" };

export function createReadingWorkspace() {
  return uiPlugin(readingWorkspaceUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reading-workspace",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
