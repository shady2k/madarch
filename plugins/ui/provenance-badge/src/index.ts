import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const provenanceBadgeUi: UiToken = { name: "ui.provenance-badge.v1" };
export function createProvenanceBadge() {
  return uiPlugin(provenanceBadgeUi, {
    slot: "component.v1",
    componentId: "ui.provenance-badge",
    entry: new URL("./browser.ts", import.meta.url).pathname,
  });
}
