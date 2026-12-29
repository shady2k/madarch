import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionProjectionUi: UiToken = { name: "ui.collection-projection", version: "1.0.0" };

export function createCollectionProjection() {
  return uiPlugin(collectionProjectionUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-projection",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
