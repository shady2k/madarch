import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingContentUi: UiToken = { name: "ui.reading-content", version: "1.0.0" };
export function createReadingContent() {
  return uiPlugin(readingContentUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reading-content",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
