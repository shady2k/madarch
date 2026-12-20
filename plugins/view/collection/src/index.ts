import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionUi: UiToken = { name: "view.collection.v1" };
export function createCollection() {
  return uiPlugin(collectionUi, [
    {
      slot: "component.v1",
      componentId: "view.collection",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page.v1",
      pageId: "collection",
      page: {
        id: "collection",
        title: "Collection",
        route: { prefix: "collection", arity: 2 },
        nodes: [{ componentId: "view.collection", instanceId: "collection-main" }],
      },
    },
  ]);
}
