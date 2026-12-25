import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const toggleUi: UiToken = { name: "ui.toggle", version: "1.0.0" };

export function createToggle() {
  return uiPlugin(toggleUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.toggle",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
