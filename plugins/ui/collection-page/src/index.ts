import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionPageUi: UiToken = { name: "ui.collection-page", version: "1.0.0" };

export function createCollectionPage() {
  return uiPlugin(collectionPageUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-page",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
