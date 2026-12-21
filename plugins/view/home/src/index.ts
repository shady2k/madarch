import { t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";
export const homeUi: UiToken = { name: "view.home", version: "1.0.0" };
export function createHome() {
  const entry = new URL("./browser.tsx", import.meta.url).pathname;
  const page = {
    id: "home",
    title: t("project-map"),
    defaultRoute: { priority: 1 },
    nodes: [{ componentId: "view.home", instanceId: "home-main" }],
  };
  return uiPlugin(homeUi, [
    { slot: "component", version: "1.0.0", componentId: "view.home", framework: "react", entry },
    { slot: "page", version: "1.0.0", pageId: "home", page },
  ]);
}
