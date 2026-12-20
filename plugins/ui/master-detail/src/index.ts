import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const masterDetailUi: UiToken = { name: "ui.master-detail.v1" };
export function createMasterDetail() {
  return uiPlugin(masterDetailUi, {
    slot: "component.v1",
    componentId: "ui.master-detail",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
