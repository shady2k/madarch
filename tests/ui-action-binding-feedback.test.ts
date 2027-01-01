import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import {
  subscribeToToasts,
  type UiButtonProps,
  type UiComponentContext,
  type UiToast,
} from "../packages/contracts/ui/src/index.ts";
import { t } from "../plugins/ui/action-binding/src/messages.ts";
import ActionBindingPlugin from "../plugins/ui/action-binding/src/browser.tsx";

const completeOperation = {
  name: "task.complete",
  owner: "task",
  description: "Complete",
} satisfies OperationDescriptor;

function failingContext(calls: UiButtonProps[]): UiComponentContext {
  return fixtureUiContext(
    {
      "ui.button": fixtureProps<UiButtonProps>(
        (props) => createElement("button", { type: props.type }, props.children),
        calls,
      ),
    },
    {
      instanceId: "action-feedback-test",
      operations: [completeOperation],
      invoke: () => Promise.reject(new Error("offline")),
    },
  );
}

test("ui.action-binding reports rejected commands through the UI Kit toast channel", async () => {
  const toasts: UiToast[] = [];
  const unsubscribe = subscribeToToasts((toast) => toasts.push(toast));
  try {
    const calls: UiButtonProps[] = [];
    const context = failingContext(calls);
    const props = { command: completeOperation.name, label: "Complete task", testId: "complete-task" };
    renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props }));
    calls[0]?.onClick?.({});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(toasts).toEqual([{ variant: "alert", message: t("action-failed") }]);
    expect(t("action-failed")).not.toBe("action-failed");
  } finally {
    unsubscribe();
  }
});
