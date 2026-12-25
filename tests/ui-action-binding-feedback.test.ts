import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { subscribeToToasts, type UiComponentContext, type UiToast } from "../packages/contracts/ui/src/index.ts";
import { t } from "../plugins/ui/action-binding/src/messages.ts";
import ActionBindingPlugin from "../plugins/ui/action-binding/src/browser.tsx";

const completeOperations = [
  { name: "task.complete", owner: "task", description: "Complete" },
] as unknown as OperationDescriptor[];

function clickButton(button: { readonly onClick?: (event: unknown) => void } | undefined): void {
  button?.onClick?.({});
}

function failingContext(calls: Record<string, unknown>[]): UiComponentContext {
  return {
    instanceId: "action-feedback-test",
    componentId: "test",
    operations: completeOperations,
    signal: new AbortController().signal,
    invoke: () => Promise.reject(new Error("offline")),
    hasReactComponent: (id: string) => id === "ui.button",
    component: (id: string) => {
      if (id !== "ui.button") throw new Error(`unexpected component ${id}`);
      return (p: Record<string, unknown>): ReactElement => {
        calls.push(p);
        return createElement("button", { type: p.type }, p.children as ReactNode);
      };
    },
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
  } as unknown as UiComponentContext;
}

test("ui.action-binding reports rejected commands through the UI Kit toast channel", async () => {
  const toasts: UiToast[] = [];
  const unsubscribe = subscribeToToasts((toast) => toasts.push(toast));
  try {
    const calls: Record<string, unknown>[] = [];
    const context = failingContext(calls);
    const props = { command: "task.complete", label: "Complete task", testId: "complete-task" };
    renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props }));
    clickButton(calls[0] as { readonly onClick?: (event: unknown) => void } | undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toasts).toEqual([{ variant: "alert", message: t("action-failed") }]);
    expect(t("action-failed")).not.toBe("action-failed");
  } finally {
    unsubscribe();
  }
});
