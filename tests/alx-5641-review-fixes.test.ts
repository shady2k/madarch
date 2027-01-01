import "./dom.ts";
import { expect, test } from "bun:test";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext, UiComponentType, UiDiagramFrameProps } from "../packages/contracts/ui/src/index.ts";
import DiagramFrame from "../plugins/ui/diagram-frame/src/browser.tsx";
import { FormField } from "../plugins/ui/form/src/form-parts.tsx";

function waitForMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeFormContext(signal: AbortSignal): UiComponentContext {
  return {
    instanceId: "test-diagram-frame",
    componentId: "ui.diagram-frame",
    operations: [],
    invoke: () => Promise.resolve(undefined),
    signal,
    subscribeEvent: () => () => undefined,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id: string) =>
      id === "ui.segmented-choice" || id === "ui.code-frame" || id === "ui.alert" || id === "ui.reading-content",
    component: <P extends object = Readonly<Record<string, unknown>>>(id: string): UiComponentType<P> => {
      const render = (rawProps: Record<string, unknown>) => {
        if (id === "ui.button") {
          return createElement(
            "button",
            {
              type: "button",
              onClick: rawProps.onClick as (() => void) | undefined,
              title: rawProps.title as string | undefined,
              "aria-label": rawProps["aria-label"] as string | undefined,
            },
            rawProps.children as ReactNode,
          );
        }
        if (id === "ui.segmented-choice") {
          const options = (rawProps.options ?? []) as readonly { value: string; label: string }[];
          const value = String(rawProps.value ?? "");
          const onChange = rawProps.onChange as (next: string) => void;
          return createElement(
            "div",
            { "data-testid": "mode-switch" },
            ...options.map((opt) =>
              createElement(
                "button",
                {
                  key: opt.value,
                  type: "button",
                  "data-mode-option": opt.value,
                  "aria-pressed": value === opt.value,
                  onClick: () => {
                    onChange(opt.value);
                  },
                },
                opt.label,
              ),
            ),
          );
        }
        if (id === "ui.reading-content") {
          return createElement("div", { "data-testid": "reading-content" }, String(rawProps.text ?? ""));
        }
        if (id === "ui.code-frame") {
          return createElement("pre", { "data-testid": "code-frame" }, String(rawProps.code ?? ""));
        }
        if (id === "ui.alert") {
          return createElement(
            "div",
            { "data-testid": "diagram-error-alert", role: "alert" },
            rawProps.title as ReactNode,
            rawProps.description as ReactNode,
            rawProps.children as ReactNode,
          );
        }
        if (id === "ui.dialog") {
          return rawProps.open
            ? createElement("div", { "data-testid": "dialog" }, rawProps.children as ReactNode)
            : null;
        }
        return createElement("div", null, rawProps.children as ReactNode);
      };
      return render as unknown as UiComponentType<P>;
    },
  };
}

test("FormField emits data-field-layout='compact' only when layout='compact'", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(
            FormField,
            { label: "Таймаут", layout: "compact" },
            createElement("input", { type: "number", defaultValue: "60" }),
          ),
          createElement(FormField, { label: "Обычное" }, createElement("input", { type: "text", defaultValue: "ok" })),
        ),
      );
    });
    const fields = host.querySelectorAll(".ui-form-field");
    expect(fields.length).toBe(2);
    expect(fields[0]?.getAttribute("data-field-layout")).toBe("compact");
    expect(fields[1]?.getAttribute("data-field-layout")).toBeNull();
  } finally {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  }
});

test("DiagramFrame observes error marker on newly mounted box after switching code -> diagram", async () => {
  const controller = new AbortController();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const props: UiDiagramFrameProps = {
    title: "Test diagram",
    format: "mermaid",
    source: "graph TD; A-->B;",
    engines: [{ id: "mermaid", label: "Mermaid", format: "mermaid", source: "graph TD; A-->B;" }],
  };
  try {
    await act(async () => {
      root.render(createElement(DiagramFrame, { context: makeFormContext(controller.signal), props }));
    });
    const firstBox = host.querySelector(".dg-zoom-box");
    expect(firstBox).not.toBeNull();

    const codeBtn = host.querySelector<HTMLButtonElement>("[data-mode-option='code']");
    expect(codeBtn).not.toBeNull();
    await act(async () => {
      codeBtn?.click();
    });
    expect(host.querySelector(".dg-zoom-box")).toBeNull();
    expect(host.querySelector("[data-testid='code-frame']")).not.toBeNull();

    const diagramBtn = host.querySelector<HTMLButtonElement>("[data-mode-option='diagram']");
    expect(diagramBtn).not.toBeNull();
    await act(async () => {
      diagramBtn?.click();
    });
    const secondBox = host.querySelector(".dg-zoom-box");
    expect(secondBox).not.toBeNull();
    expect(secondBox).not.toBe(firstBox);

    await act(async () => {
      const marker = document.createElement("div");
      marker.setAttribute("data-diagram-error", "1");
      marker.setAttribute("data-diagram-error-detail", "Mermaid parse failure after mode switch");
      secondBox?.appendChild(marker);
      await waitForMacrotask();
    });

    const alert = host.querySelector("[data-testid='diagram-error-alert']");
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Mermaid parse failure after mode switch");
    expect(host.querySelector(".dg-zoom-box")).toBeNull();
  } finally {
    controller.abort();
    await act(async () => {
      root.unmount();
    });
    host.remove();
  }
});
