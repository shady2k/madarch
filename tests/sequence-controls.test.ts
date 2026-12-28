import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiDiagramFrameProps, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { DomElementBridge, mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { sanitizeDiagram } from "../plugins/renderer/mermaid/src/browser.ts";
import type { SequenceItem } from "../plugins/ui/sequence-view/src/data.ts";
import { readSequence } from "../plugins/ui/sequence-view/src/data.ts";
import { MermaidSequence } from "../plugins/ui/sequence-view/src/diagram.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

void test("only linked steps enter the sequence diagram; all steps remain readable", () => {
  const sequence = readSequence({
    participants: [{ id: "actor", label: "Actor" }],
    steps: [
      { id: "plain", order: 2, label: "Read the result" },
      { id: "legacy", order: 1, label: "Save", from: "actor", to: "actor", note: "Keep this note" },
      { id: "dangling", order: 3, label: "Notify", from: "actor", to: "missing" },
    ],
  });
  assert.ok(sequence);
  assert.deepEqual(
    sequence.steps.map(({ id }) => id),
    ["legacy", "plain", "dangling"],
  );
  assert.deepEqual(
    sequence.diagramSteps.map(({ id, note }) => ({ id, note })),
    [{ id: "legacy", note: "Keep this note" }],
  );
});

void test("sanitized sequence controls retain button roles and activate by type and ID", async () => {
  const sequence = readSequence({
    participants: [
      { id: "shared", label: "Caller" },
      { id: "server", label: "Server" },
    ],
    steps: [{ id: "shared", order: 1, from: "shared", to: "server", label: "Request" }],
  });
  assert.ok(sequence);
  const context = fixtureContext();
  const selected: string[] = [];
  const root = document.body.appendChild(document.createElement("main"));
  try {
    await SharedReact.act(() => {
      root.append(
        mountReactComponent(
          () =>
            SharedReact.createElement(MermaidSequence, {
              context,
              sequence,
              select: (item: SequenceItem) => {
                selected.push(item.label);
              },
            }),
          context,
        ),
      );
    });
    activateControls(root);
    assert.deepEqual(selected, ["Caller", "Request"]);
  } finally {
    root.remove();
  }
});

function fixtureContext(): UiComponentContext {
  const Frame: UiReactComponent<UiDiagramFrameProps> = ({ props }) => {
    const rendered = document.createElement("div");
    rendered.append(
      sanitizeDiagram(
        `<svg xmlns="http://www.w3.org/2000/svg">
    <g data-et="participant" data-diagram-id="shared" tabindex="0"><text>Caller</text></g>
    <text data-et="message" data-diagram-id="shared" tabindex="0">Request</text>
  </svg>`,
        { onActivate: props?.onActivate },
      ),
    );
    return SharedReact.createElement(DomElementBridge, { element: rendered });
  };
  return {
    componentId: "ui.sequence-view",
    instanceId: "sequence-test",
    signal: new AbortController().signal,
    operations: [],
    component: createComponentLookup(new Map([["ui.diagram-frame", { render: Frame, framework: "react" }]])),
    invoke: () => Promise.reject(new Error("Unexpected operation")),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

function activateControls(root: ParentNode): void {
  const actor = root.querySelector('[data-et="participant"][data-diagram-id="shared"][role="button"]');
  const message = root.querySelector('[data-et="message"][data-diagram-id="shared"][role="button"]');
  assert.ok(actor);
  assert.ok(message);
  assert.equal(actor.getAttribute("tabindex"), "0");
  assert.equal(message.getAttribute("tabindex"), "0");
  actor.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  message.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  message.setAttribute("data-et", "unknown");
  message.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}
