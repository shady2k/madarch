import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const logViewerUi: UiToken = { name: "ui.log-viewer", version: "1.0.0" };
export function createLogViewer() {
  return uiPlugin(logViewerUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.log-viewer",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
