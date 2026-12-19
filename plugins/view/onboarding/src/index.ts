import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const onboardingUi: UiToken = { name: "view.onboarding.v1" };
export function createOnboarding() {
  return uiPlugin(onboardingUi, {
    slot: "onboarding",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
