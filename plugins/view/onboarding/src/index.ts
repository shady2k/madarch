import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const onboardingUi: UiToken = { name: "view.onboarding.v1" };
export function createOnboarding() {
  return uiPlugin(onboardingUi, [
    {
      slot: "component.v1",
      componentId: "view.onboarding",
      framework: "react",
      entry: new URL("./browser.tsx", import.meta.url).pathname,
    },
    {
      slot: "page.v1",
      pageId: "onboarding",
      page: {
        id: "onboarding",
        title: "Onboarding",
        defaultRoute: {
          priority: 10,
          when: { operation: "workspace.current", select: "workspace", exists: false },
        },
        nodes: [{ componentId: "view.onboarding", instanceId: "onboarding-main" }],
      },
    },
  ]);
}
