import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const spaceSwitcherUi: UiToken = { name: "ui.space-switcher", version: "1.0.0" };
export function createSpaceSwitcher() {
  return uiPlugin(spaceSwitcherUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.space-switcher",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
