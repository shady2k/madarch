import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingPageUi: UiToken = { name: "ui.reading-page", version: "1.0.0" };

export function createReadingPage() {
  return uiPlugin(readingPageUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reading-page",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
