import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionEntryUi: UiToken = { name: "ui.collection-entry", version: "1.0.0" };

export function createCollectionEntry() {
  return uiPlugin(collectionEntryUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-entry",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
