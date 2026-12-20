import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readingContentUi: UiToken = { name: "ui.reading-content.v1" };
export function createReadingContent() {
  return uiPlugin(readingContentUi, {
    slot: "component.v1",
    componentId: "ui.reading-content",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
