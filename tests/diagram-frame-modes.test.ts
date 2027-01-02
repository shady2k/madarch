import "./dom.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDialogProps,
  UiReactComponent,
  UiRenderOptions,
} from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { bindDiagram } from "../plugins/renderer/mermaid/src/bindings.ts";
import { sanitizeDiagram } from "../plugins/renderer/mermaid/src/browser.ts";
import DiagramFrame, { computeFitMaxHeight } from "../plugins/ui/diagram-frame/src/browser.tsx";
import en from "../plugins/ui/diagram-frame/locales/en.json";
import ru from "../plugins/ui/diagram-frame/locales/ru.json";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

void it("preserves the typed ER node ID through Mermaid's SVG prefix and browser activation", () => {
  const svg =
    '<svg id="diagram-1" xmlns="http://www.w3.org/2000/svg"><g class="node" id="diagram-1-entity-T2-1"/></svg>';
  const bound = bindDiagram(svg, {
    format: "mermaid",
    erd: { entities: [{ id: "T2", label: "parent", attributes: [] }], relationships: [] },
  });
  const activated: Parameters<NonNullable<UiRenderOptions["onActivate"]>>[0][] = [];
  const fragment = sanitizeDiagram(bound, {
    onActivate: (event) => {
      activated.push(event);
    },
  });
  const node = fragment.querySelector('[data-diagram-id="T2"]');
  assert.ok(node);
  node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  assert.deepEqual(activated, [{ type: "node", id: "T2" }]);
});

const MockButton: UiReactComponent<UiButtonProps> = ({ props }) =>
  SharedReact.createElement(
    "button",
    {
      type: "button",
      "aria-label": props?.["aria-label"],
      "aria-pressed": props?.["aria-pressed"] !== undefined ? String(props["aria-pressed"]) : undefined,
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

const MockDialog: UiReactComponent<UiDialogProps> = ({ props }) =>
  SharedReact.createElement(
    "div",
    { className: "mock-dialog" },
    props?.trigger as ReturnType<typeof SharedReact.createElement>,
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
    renderBlock: () => document.createElement("div"),
    operations: [],
    route: [],
    signal: new AbortController().signal,
    instanceId: "diagram-frame-test",
    componentId: "ui.diagram-frame",
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

async function mountFrame(extraProps: { readonly defaultZoom?: "fit" | "actual" } = {}): Promise<HTMLDivElement> {
  const host = document.body.appendChild(document.createElement("div"));
  const context = makeContext();
  await SharedReact.act(() => {
    host.append(
      mountReactComponent(
        () =>
          SharedReact.createElement(DiagramFrame, {
            context,
            props: { title: "Pipeline", format: "mermaid", source: "flowchart LR\nA-->B", ...extraProps },
          }),
        context,
      ),
    );
  });
  return host;
}

function assertModeClasses(box: Element, mode: "actual" | "fit"): void {
  const expectedWidth =
    mode === "fit" ? "[--diagram-svg-max-width:min(100%,var(--diagram-nat-w,100%))]" : "[--diagram-svg-max-width:none]";
  const expectedHeight =
    mode === "fit" ? "[--diagram-svg-max-height:min(var(--diagram-fit-max-h,72vh)," : "[--diagram-svg-max-height:none]";
  const content = box.querySelector(".dg-zoom-content");
  assert.ok(content);
  assert.ok(content.className.includes(expectedWidth));
  assert.ok(content.className.includes(expectedHeight));
}

function assertMode(host: Element, mode: "actual" | "fit", readout: string | null, pressedLabel: string | null): void {
  const box = host.querySelector(".dg-zoom-box");
  const output = host.querySelector(".dg-zoom-bar output");
  const fitBtn = host.querySelector<HTMLButtonElement>('.dg-zoom-bar button[aria-label="Fit"]');
  const actualBtn = host.querySelector<HTMLButtonElement>('.dg-zoom-bar button[aria-label="Actual size"]');
  assert.ok(box && fitBtn && actualBtn);
  assert.equal(box.getAttribute("data-diagram-mode"), mode);
  assert.equal(output?.textContent ?? null, readout);
  assert.equal(actualBtn.getAttribute("aria-pressed"), String(pressedLabel === "Actual size"));
  assert.equal(fitBtn.getAttribute("aria-pressed"), String(pressedLabel === "Fit"));
  assertModeClasses(box, mode);
}

async function clickLabel(host: Element, label: string): Promise<void> {
  const btn = host.querySelector<HTMLButtonElement>(`.dg-zoom-bar button[aria-label=${JSON.stringify(label)}]`);
  assert.ok(btn, `button ${label} not found`);
  await SharedReact.act(() => {
    btn.click();
  });
}

void describe("mermaid sanitizeDiagram natural sizing", () => {
  void it("replaces percentage width and max-width with natural viewBox dimensions and responsive default", () => {
    const raw =
      '<svg width="100%" style="max-width: 2450.4px; background: transparent" viewBox="-8 -8 2450.4 319.2"><text>Stage</text></svg>';
    const svg = sanitizeDiagram(raw).querySelector("svg");
    assert.ok(svg);
    assert.equal(svg.getAttribute("width"), "2451");
    assert.equal(svg.getAttribute("height"), "320");
    assert.equal(svg.style.getPropertyValue("--diagram-nat-w"), "2451px");
    assert.equal(svg.style.getPropertyValue("--diagram-nat-h"), "320px");
    assert.equal(svg.style.getPropertyValue("width"), "var(--diagram-svg-width, 2451px)");
    assert.equal(svg.style.getPropertyValue("max-width"), "var(--diagram-svg-max-width, 100%)");
    assert.equal(svg.style.getPropertyValue("max-height"), "var(--diagram-svg-max-height, none)");
    assert.equal(svg.style.getPropertyValue("height"), "auto");
    assert.equal(svg.style.getPropertyValue("background"), "transparent");
  });

  void it("parses full SVG numeric syntax including exponents and leading/trailing decimals", () => {
    const sci = sanitizeDiagram('<svg width="100%" viewBox="0 0 1.2e3 3e2"></svg>').querySelector("svg");
    assert.ok(sci);
    assert.equal(sci.getAttribute("width"), "1200");
    assert.equal(sci.getAttribute("height"), "300");
    const comma = sanitizeDiagram('<svg width="100%" viewBox="-1e1, +2.5, .5e3, 100."></svg>').querySelector("svg");
    assert.ok(comma);
    assert.equal(comma.getAttribute("width"), "500");
    assert.equal(comma.getAttribute("height"), "100");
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

  void it("defaults to fit mode, switches to 100% actual size, and steps zoom from the actual fit ratio", async () => {
    const host = await mountFrame();
    try {
      assertMode(host, "fit", null, "Fit");
      await clickLabel(host, "Actual size");
      assertMode(host, "actual", "100%", "Actual size");
      await clickLabel(host, "Fit");
      assertMode(host, "fit", null, "Fit");
      await clickLabel(host, "Zoom in");
      assertMode(host, "actual", "125%", null);
      await clickLabel(host, "Actual size");
      assertMode(host, "actual", "100%", "Actual size");

      const svg = host.querySelector<SVGSVGElement>(".dg-zoom-box svg");
      assert.ok(svg);
      svg.setAttribute("width", "1200");
      svg.setAttribute("height", "300");
      svg.getBoundingClientRect = () => ({ width: 300, height: 75 }) as DOMRect;

      await clickLabel(host, "Fit");
      await clickLabel(host, "Zoom out");
      assertMode(host, "actual", "20%", null);

      await clickLabel(host, "Fit");
      await clickLabel(host, "Zoom in");
      assertMode(host, "actual", "32%", null);
    } finally {
      host.remove();
    }
  });
});

function stubBoxMetrics(
  box: HTMLDivElement,
  metrics: { readonly cw: number; readonly ch: number; readonly sw: number; readonly sh: number },
): void {
  Object.defineProperty(box, "clientWidth", { value: metrics.cw, configurable: true });
  Object.defineProperty(box, "clientHeight", { value: metrics.ch, configurable: true });
  Object.defineProperty(box, "scrollWidth", { value: metrics.sw, configurable: true });
  Object.defineProperty(box, "scrollHeight", { value: metrics.sh, configurable: true });
  box.scrollLeft = 0;
  box.scrollTop = 0;
  box.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: metrics.cw, bottom: metrics.ch, width: metrics.cw, height: metrics.ch }) as DOMRect;
}

function makeMockNode(left: number, top: number, width: number, height: number): SVGGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "g");
  el.setAttribute("class", "node");
  el.getBoundingClientRect = () => ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
  return el;
}

async function appendNodesAndFlush(svg: SVGSVGElement, nodes: readonly SVGGElement[]): Promise<void> {
  await SharedReact.act(async () => {
    svg.append(...nodes);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function assertInitialScroll(
  metrics: { readonly cw: number; readonly ch: number; readonly sw: number; readonly sh: number },
  nodes: readonly SVGGElement[],
  expected: { readonly left: number; readonly top: number },
): Promise<void> {
  const host = await mountFrame({ defaultZoom: "actual" });
  try {
    const box = host.querySelector<HTMLDivElement>(".dg-zoom-box");
    const svg = box?.querySelector("svg");
    assert.ok(box && svg);
    stubBoxMetrics(box, metrics);
    await appendNodesAndFlush(svg, nodes);
    assert.equal(box.scrollLeft, expected.left);
    assert.equal(box.scrollTop, expected.top);
  } finally {
    host.remove();
  }
}

void describe("diagram-frame defaultZoom option", () => {
  void it("opens in 100% actual size when defaultZoom is actual and toggles cleanly with fit", async () => {
    const host = await mountFrame({ defaultZoom: "actual" });
    try {
      assertMode(host, "actual", "100%", "Actual size");
      await clickLabel(host, "Fit");
      assertMode(host, "fit", null, "Fit");
      await clickLabel(host, "Actual size");
      assertMode(host, "actual", "100%", "Actual size");
    } finally {
      host.remove();
    }
  });

  void it("scrolls initial actual-size viewport to the leftmost offscreen node once rendered", () =>
    assertInitialScroll(
      { cw: 334, ch: 500, sw: 1044, sh: 1200 },
      [makeMockNode(400, 100, 160, 60), makeMockNode(20, 520, 150, 60)],
      { left: 0, top: 300 },
    ));

  void it("keeps scroll at origin when the leftmost node is already visible", () =>
    assertInitialScroll({ cw: 872, ch: 600, sw: 1044, sh: 900 }, [makeMockNode(24, 120, 160, 60)], {
      left: 0,
      top: 0,
    }));
});

void describe("diagram-frame dynamic fit height", () => {
  void it("computes fit max height from actual box height and non-SVG chrome taller than 4rem", () => {
    const box = document.body.appendChild(document.createElement("div"));
    try {
      box.style.maxHeight = "600px";
      box.style.boxSizing = "border-box";
      box.style.borderTopWidth = "2px";
      box.style.borderBottomWidth = "2px";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.getBoundingClientRect = () => ({ height: 560 }) as DOMRect;
      const details = document.createElement("details");
      box.append(svg, details);
      Object.defineProperty(box, "scrollHeight", { value: 650, configurable: true });
      // chrome = 650 - 560 = 90px (> 4rem), border = 4px -> available = 600 - 4 - 90 = 506px
      assert.equal(computeFitMaxHeight(box), 506);

      details.open = true;
      assert.equal(computeFitMaxHeight(box), null);
    } finally {
      box.remove();
    }
  });
});
