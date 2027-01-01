import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";

const unexpectedRender = (): never => {
  throw new Error("Event feed hooks should not render child components");
};

export function eventFeedContext(overrides: Partial<UiComponentContext>): UiComponentContext {
  return {
    instanceId: "event-feed-test",
    componentId: "page.events",
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.reject(new Error("Unexpected operation in event feed test")),
    renderBlock: unexpectedRender,
    renderComponent: unexpectedRender,
    component: unexpectedRender,
    ...overrides,
  };
}
