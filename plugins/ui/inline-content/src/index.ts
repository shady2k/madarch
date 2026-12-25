import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const inlineContentUi: UiToken = { name: "ui.inline-content", version: "1.0.0" };

export function createInlineContent() {
  return uiPlugin(inlineContentUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.inline-content",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
