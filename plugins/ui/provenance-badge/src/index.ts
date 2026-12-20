import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const provenanceBadgeUi: UiToken = { name: "ui.provenance-badge", version: "1.0.0" };
export function createProvenanceBadge() {
  return uiPlugin(provenanceBadgeUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.provenance-badge",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
