import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionActionsUi: UiToken = { name: "ui.collection-actions", version: "1.0.0" };

export function createCollectionActions() {
  return uiPlugin(collectionActionsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-actions",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
