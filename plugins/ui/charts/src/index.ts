import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const chartsUi: UiToken = { name: "ui.charts", version: "1.0.0" };
export function createCharts() {
  return uiPlugin(chartsUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.charts",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
