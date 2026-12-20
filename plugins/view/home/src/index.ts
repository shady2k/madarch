import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const homeUi: UiToken = { name: "view.home", version: "1.0.0" };
export function createHome() {
  return uiPlugin(homeUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "view.home",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page",
      version: "1.0.0",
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
