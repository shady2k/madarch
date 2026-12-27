import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const workCollectionUi: UiToken = { name: "ui.work-collection", version: "1.0.0" };

export function createWorkCollection() {
  return uiPlugin(workCollectionUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.work-collection",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
