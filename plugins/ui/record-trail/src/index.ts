import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const recordTrailUi: UiToken = { name: "ui.record-trail", version: "1.0.0" };

export function createRecordTrail() {
  return uiPlugin(recordTrailUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.record-trail",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
