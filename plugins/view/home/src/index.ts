import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const homeUi: UiToken = { name: "view.home.v1" };
export function createHome() {
  return uiPlugin(homeUi, [
    {
      slot: "component.v1",
      componentId: "view.home",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page.v1",
      pageId: "home",
      page: {
        id: "home",
        title: "Home",
        defaultRoute: { priority: 1 },
        nodes: [{ componentId: "view.home", instanceId: "home-main" }],
      },
    },
  ]);
}
