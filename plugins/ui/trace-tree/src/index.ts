import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const traceTreeUi: UiToken = { name: "ui.trace-tree", version: "1.0.0" };

export function createTraceTree() {
  return uiPlugin(traceTreeUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.trace-tree",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
