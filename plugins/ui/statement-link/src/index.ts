import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const statementLinkUi: UiToken = { name: "ui.statement-link", version: "1.0.0" };

export function createStatementLink() {
  return uiPlugin(statementLinkUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.statement-link",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
