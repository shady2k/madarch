import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const disclosureUi: UiToken = { name: "ui.disclosure", version: "1.0.0" };

export function createDisclosure() {
  return uiPlugin(disclosureUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.disclosure",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
