import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionViewUi: UiToken = { name: "ui.collection-view", version: "1.0.0" };
export function createCollectionView() {
  return uiPlugin(collectionViewUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-view",
    framework: "react",
    renders: { format: "row-set", version: "1.0.0" },
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
