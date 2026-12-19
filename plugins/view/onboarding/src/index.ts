import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const onboardingUi: UiToken = { name: "ui.onboarding.v1" };

export function createOnboarding() {
  return uiPlugin(onboardingUi, {
    slot: "onboarding",
    entry: new URL("./browser.ts", import.meta.url).pathname,
  });
}
