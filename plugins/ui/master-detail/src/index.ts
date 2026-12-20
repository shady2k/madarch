import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const masterDetailUi: UiToken = { name: "ui.master-detail", version: "1.0.0" };
export function createMasterDetail() {
  return uiPlugin(masterDetailUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.master-detail",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
