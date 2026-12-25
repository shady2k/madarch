import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const chartsRendererUi: UiToken = { name: "ui.renderer.charts", version: "1.0.0" };

export function createChartsRenderer() {
  return uiPlugin(chartsRendererUi, {
    slot: "renderer",
    version: "1.0.0",
    entry: new URL("./browser.ts", import.meta.url).pathname,
    formats: ["chart"],
  });
}
