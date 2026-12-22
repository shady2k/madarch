import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const iconUi: UiToken = { name: "ui.icon", version: "1.0.0" };

export function createIcon() {
  return uiPlugin(iconUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.icon",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
