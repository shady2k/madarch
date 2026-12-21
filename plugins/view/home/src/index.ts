import { pageLocales, t } from "./messages.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";
export const homeUi: UiToken = { name: "view.home", version: "1.0.0" };
export function createHome() {
  const entry = new URL("./browser.tsx", import.meta.url).pathname;
  const nodes = [{ componentId: "view.home", instanceId: "home-main" }];
  const page = { id: "home", title: t("project-map"), locales: pageLocales, defaultRoute: { priority: 1 }, nodes };
  return uiPlugin(homeUi, [
    { slot: "component", version: "1.0.0", componentId: "view.home", framework: "react", entry },
    { slot: "page", version: "1.0.0", pageId: "home", page },
  ]);
}
