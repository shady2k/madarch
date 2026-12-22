import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const diagramFrameUi: UiToken = { name: "ui.diagram-frame", version: "1.0.0" };

export function createDiagramFrame() {
  return uiPlugin(diagramFrameUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.diagram-frame",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
