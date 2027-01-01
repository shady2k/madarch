import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingLayoutUi: UiToken = { name: "ui.reading-layout", version: "1.0.0" };

export function createReadingLayout() {
  return uiPlugin(readingLayoutUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reading-layout",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
