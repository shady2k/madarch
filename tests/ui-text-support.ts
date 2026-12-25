import "./dom.ts";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext, createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import CodeFrame from "../plugins/ui/code-frame/src/browser.tsx";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import MetadataLine from "../plugins/ui/metadata-line/src/browser.tsx";
import Stack from "../plugins/ui/stack/src/browser.tsx";
import SyntaxToken from "../plugins/ui/syntax-token/src/browser.tsx";
import TechnicalText from "../plugins/ui/technical-text/src/browser.tsx";
import Text from "../plugins/ui/text/src/browser.tsx";
import Typography from "../plugins/ui/typography/src/browser.tsx";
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
        ["ui.stack", Stack],
        ["ui.text", Text],
        ["ui.typography", Typography],
        ["ui.inline-content", InlineContent],
        ["ui.metadata-line", MetadataLine],
        ["ui.syntax-token", SyntaxToken],
        ["ui.technical-text", TechnicalText],
        ["ui.code-frame", CodeFrame],
      ] as const
    ).map(([id, render]) => [id, { render: render as UiReactComponent, framework: react.framework }]),
  ),
);
const context: UiComponentContext = {
  instanceId: "text-test",
  componentId: "test",
  operations: [],
  invoke: () => Promise.resolve({}),
  signal: new AbortController().signal,
  component: lookup,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
};

export async function renderComponent(Component: UiReactComponent, props: Record<string, unknown>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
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
    async cleanup() {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}
