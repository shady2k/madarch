import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const homeUi: UiToken = { name: "view.home.v1" };
export function createHome() {
  return uiPlugin(homeUi, { slot: "home", entry: new URL("./browser.ts", import.meta.url).pathname });
}
