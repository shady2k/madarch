import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UiButtonProps, UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { sanitizeDiagram } from "../plugins/renderer/mermaid/src/browser.ts";
import DiagramFrame from "../plugins/ui/diagram-frame/src/browser.tsx";
import en from "../plugins/ui/diagram-frame/locales/en.json";
import ru from "../plugins/ui/diagram-frame/locales/ru.json";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const MockButton: UiReactComponent<UiButtonProps> = ({ props }) =>
  SharedReact.createElement(
    "button",
    {
      type: "button",
      "aria-label": props?.["aria-label"],
      "aria-pressed": props?.["aria-pressed"],
      disabled: props?.disabled,
      onClick: props?.onClick,
    },
    props?.children as ReturnType<typeof SharedReact.createElement>,
  );

const MockReading: UiReactComponent<{ readonly format?: string }> = ({ props }) =>
  SharedReact.createElement(
    "div",
    { className: "diagram diagram-mermaid-browser", "data-format": props?.format ?? "" },
    SharedReact.createElement("svg", { width: "2000", height: "300", viewBox: "0 0 2000 300" }),
  );

const MockDialog: UiReactComponent<{ readonly trigger?: unknown; readonly children?: unknown }> = ({ props }) =>
  SharedReact.createElement(
    "div",
    { className: "mock-dialog" },
    props?.trigger as ReturnType<typeof SharedReact.createElement>,
    SharedReact.createElement("div", null, props?.children as ReturnType<typeof SharedReact.createElement>),
  );

function makeContext(): UiComponentContext {
  return {
    component: createComponentLookup(
      new Map([
        ["ui.button", { render: MockButton, framework: "react" }],
        ["ui.reading-content", { render: MockReading, framework: "react" }],
        ["ui.dialog", { render: MockDialog, framework: "react" }],
      ]),
    ),
    invoke: () => Promise.resolve({}),
    navigate: () => undefined,
    renderBlock: () => document.createElement("div"),
    operations: [],
    route: [],
    theme: "light",
  } as unknown as UiComponentContext;
}

async function mountFrame(): Promise<HTMLDivElement> {
  const host = document.body.appendChild(document.createElement("div"));
  const context = makeContext();
  await SharedReact.act(() => {
    host.append(
      mountReactComponent(
        () =>
          SharedReact.createElement(DiagramFrame, {
            context,
            props: { title: "Pipeline", format: "mermaid", source: "flowchart LR\nA-->B" },
          }),
        context,
      ),
    );
  });
  return host;
}

function assertMode(host: Element, mode: "actual" | "fit", readout: string, pressedLabel: string | null): void {
  const box = host.querySelector(".dg-zoom-box");
  const output = host.querySelector(".dg-zoom-bar output");
  const fitBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Fit"]');
  const actualBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Actual size"]');
  assert.ok(box && output && fitBtn && actualBtn);
  assert.equal(box.getAttribute("data-diagram-mode"), mode);
  assert.equal(output.textContent, readout);
  assert.equal(actualBtn.getAttribute("aria-pressed"), String(pressedLabel === "Actual size"));
  assert.equal(fitBtn.getAttribute("aria-pressed"), String(pressedLabel === "Fit"));
  const expectedClass = mode === "fit" ? "[--diagram-svg-max-width:100%]" : "[--diagram-svg-max-width:none]";
  assert.ok(box.firstElementChild?.className.includes(expectedClass));
}

async function clickLabel(host: Element, label: string): Promise<void> {
  const btn = host.querySelector<HTMLButtonElement>(`button[aria-label=${JSON.stringify(label)}]`);
  assert.ok(btn, `button ${label} not found`);
  await SharedReact.act(() => {
    btn.click();
  });
}

void describe("mermaid sanitizeDiagram natural sizing", () => {
  void it("replaces percentage width and max-width with natural viewBox dimensions", () => {
    const raw =
      '<svg width="100%" style="max-width: 2450.4px; background: transparent" viewBox="-8 -8 2450.4 319.2"><text>Stage</text></svg>';
    const svg = sanitizeDiagram(raw).querySelector("svg");
    assert.ok(svg);
    assert.equal(svg.getAttribute("width"), "2451");
    assert.equal(svg.getAttribute("height"), "320");
    assert.equal(svg.style.getPropertyValue("max-width"), "var(--diagram-svg-max-width, none)");
    assert.equal(svg.style.getPropertyValue("height"), "auto");
    assert.equal(svg.style.getPropertyValue("background"), "transparent");
  });

  void it("leaves svg untouched when viewBox is missing or non-positive", () => {
    const missing = sanitizeDiagram('<svg width="100%" style="max-width: 500px"></svg>').querySelector("svg");
    assert.equal(missing?.getAttribute("width"), "100%");
    const zero = sanitizeDiagram('<svg width="100%" viewBox="0 0 0 100"></svg>').querySelector("svg");
    assert.equal(zero?.getAttribute("width"), "100%");
  });
});

void describe("diagram-frame fit vs actual size modes", () => {
  void it("exposes RU and EN locale labels for fit and actual-size", () => {
    assert.equal(en.fit, "Fit");
    assert.equal(ru.fit, "Вписать");
    assert.equal(en["actual-size"], "Actual size");
    assert.equal(ru["actual-size"], "Исходный размер");
  });

  void it("separates 100% actual size from fit mode and supports zooming from both", async () => {
    const host = await mountFrame();
    try {
      assertMode(host, "actual", "100%", "Actual size");
      await clickLabel(host, "Fit");
      assertMode(host, "fit", "Fit", "Fit");
      await clickLabel(host, "Zoom in");
      assertMode(host, "actual", "125%", null);
      await clickLabel(host, "Actual size");
      assertMode(host, "actual", "100%", "Actual size");
    } finally {
      host.remove();
    }
  });
});
