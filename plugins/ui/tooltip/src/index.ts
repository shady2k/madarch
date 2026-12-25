import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const tooltipUi: UiToken = { name: "ui.tooltip", version: "1.0.0" };

export function createTooltip() {
  return uiPlugin(tooltipUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.tooltip",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
