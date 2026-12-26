import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingRouteUi: UiToken = { name: "ui.reading-route", version: "1.0.0" };

export function createReadingRoute() {
  return uiPlugin(readingRouteUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reading-route",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
