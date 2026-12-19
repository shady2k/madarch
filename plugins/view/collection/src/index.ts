import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionUi: UiToken = { name: "view.collection.v1" };
export function createCollection() {
  return uiPlugin(collectionUi, { slot: "collection", entry: new URL("./browser.ts", import.meta.url).pathname });
}
