import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const pageHeaderUi: UiToken = { name: "ui.page-header", version: "1.0.0" };

export function createPageHeader() {
  return uiPlugin(pageHeaderUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.page-header",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
