import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const evidencePanelUi: UiToken = { name: "ui.evidence-panel", version: "1.0.0" };

export function createEvidencePanel() {
  return uiPlugin(evidencePanelUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.evidence-panel",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
