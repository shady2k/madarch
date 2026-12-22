import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const badgeUi: UiToken = { name: "ui.badge", version: "1.0.0" };

export function createBadge() {
  return uiPlugin(badgeUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.badge",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
