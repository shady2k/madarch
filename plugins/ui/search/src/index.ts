import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const searchUi: UiToken = { name: "ui.search", version: "1.0.0" };
export function createSearch() {
  return uiPlugin(searchUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.search",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
