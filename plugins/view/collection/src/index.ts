import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionUi: UiToken = { name: "view.collection.v1" };
export function createCollection() {
  return uiPlugin(collectionUi, {
    slot: "collection",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
