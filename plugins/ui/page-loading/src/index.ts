import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const pageLoadingUi: UiToken = { name: "ui.page-loading", version: "1.0.0" };

export function createPageLoading() {
  return uiPlugin(pageLoadingUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.page-loading",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
