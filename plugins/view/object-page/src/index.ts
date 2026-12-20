import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const objectPageUi: UiToken = { name: "view.object-page.v1" };
export function createObjectPage() {
  return uiPlugin(objectPageUi, [
    {
      slot: "component.v1",
      componentId: "view.object",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page.v1",
      pageId: "object",
      page: {
        id: "object",
        title: "Object",
        route: { prefix: "collection", arity: 3 },
        nodes: [{ componentId: "view.object", instanceId: "object-main" }],
      },
    },
  ]);
}
