import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const metadataLineUi: UiToken = { name: "ui.metadata-line", version: "1.0.0" };

export function createMetadataLine() {
  return uiPlugin(metadataLineUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.metadata-line",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
