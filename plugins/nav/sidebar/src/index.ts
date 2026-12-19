import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sidebarUi: UiToken = { name: "nav.sidebar.v1" };
export function createSidebar() {
  return uiPlugin(sidebarUi, { slot: "navigation", entry: new URL("./browser.ts", import.meta.url).pathname });
}
