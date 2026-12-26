import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionToolsUi: UiToken = { name: "ui.collection-tools", version: "1.0.0" };

export function createCollectionTools() {
  return uiPlugin(collectionToolsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-tools",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
