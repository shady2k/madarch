import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const spaceSwitcherUi: UiToken = { name: "ui.space-switcher.v1" };
export function createSpaceSwitcher() {
  return uiPlugin(spaceSwitcherUi, {
    slot: "component.v1",
    componentId: "ui.space-switcher",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
