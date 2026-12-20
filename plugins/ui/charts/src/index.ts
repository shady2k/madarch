import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const chartsUi: UiToken = { name: "ui.charts.v1" };
export function createCharts() {
  return uiPlugin(chartsUi, {
    slot: "component.v1",
    componentId: "ui.charts",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
