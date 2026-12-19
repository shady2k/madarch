import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sidebarUi: UiToken = { name: "nav.sidebar.v1" };
export function createSidebar() {
  return uiPlugin(sidebarUi, {
    slot: "navigation",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
