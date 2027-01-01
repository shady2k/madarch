import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const workViewUi: UiToken = { name: "ui.work-view", version: "1.0.0" };

export function createWorkView() {
  return uiPlugin(workViewUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.work-view",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
