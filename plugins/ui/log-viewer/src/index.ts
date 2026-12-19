import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const logViewerUi: UiToken = { name: "ui.log-viewer.v1" };
export function createLogViewer() {
  return uiPlugin(logViewerUi, {
    slot: "component.v1",
    componentId: "ui.log-viewer",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
