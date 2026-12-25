import "./dom.ts";
import assert from "node:assert/strict";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DateTimePanelPlugin from "../plugins/ui/date-time-panel/src/browser.tsx";
import DialogPlugin from "../plugins/ui/dialog/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import TooltipPlugin from "../plugins/ui/tooltip/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const lookup = createComponentLookup(
  new Map(
    (
      [
        ["ui.badge", BadgePlugin],
        ["ui.button", ButtonPlugin],
        ["ui.dialog", DialogPlugin],
        ["ui.field-label", FormPlugin],
        ["ui.icon", IconPlugin],
        ["ui.input", InputPlugin],
        ["ui.date-time-panel", DateTimePanelPlugin],
        ["ui.tooltip", TooltipPlugin],
      ] as const
    ).map(([id, render]) => [id, { render: render as UiReactComponent, framework: react.framework }]),
  ),
);

function makeContext(): UiComponentContext {
  return {
    instanceId: "form-test",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    component: lookup,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

export async function render(Component: UiReactComponent, props: Record<string, unknown>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const context = { ...makeContext(), props };
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: context },
        SharedReact.createElement(Component as never, { context, props }),
      ),
    );
    await Promise.resolve();
  });
  return {
    host,
    async click(el: Element | null) {
      assert.ok(el);
      await SharedReact.act(async () => {
        (el as HTMLElement).click();
        await Promise.resolve();
      });
    },
    async cleanup() {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

export { SharedReact };
