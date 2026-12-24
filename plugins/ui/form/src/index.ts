import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const formUi: UiToken = { name: "ui.form", version: "1.0.0" };

export function createForm() {
  const entry = new URL("./browser.tsx", import.meta.url).pathname;
  return uiPlugin(formUi, [
    { slot: "component", version: "1.0.0", componentId: "ui.form", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.field-label", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.form-actions", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.form-layout", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.form-field", framework: "react", entry },
  ]);
}
