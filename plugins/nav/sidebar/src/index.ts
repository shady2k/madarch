import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sidebarUi: UiToken = { name: "nav.sidebar", version: "1.0.0" };
export function createSidebar() {
  return uiPlugin(sidebarUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "nav.sidebar",
    region: "navigation",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
