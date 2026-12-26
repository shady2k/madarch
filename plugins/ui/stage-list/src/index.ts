import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const stageListUi: UiToken = { name: "ui.stage-list", version: "1.0.0" };

export function createStageList() {
  return uiPlugin(stageListUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.stage-list",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
