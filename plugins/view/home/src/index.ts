import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const homeUi: UiToken = { name: "view.home.v1" };
export function createHome() {
  return uiPlugin(homeUi, {
    slot: "home",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
