import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const sequenceViewUi: UiToken = { name: "ui.sequence-view", version: "1.0.0" };

export function createSequenceView() {
  return uiPlugin(sequenceViewUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.sequence-view",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
