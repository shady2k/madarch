import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const provenanceBadgeUi: UiToken = { name: "ui.provenance-badge.v1" };
export function createProvenanceBadge() {
  return uiPlugin(provenanceBadgeUi, {
    slot: "component.v1",
    componentId: "ui.provenance-badge",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
