import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiCopyKeyProps } from "../packages/contracts/ui/src/index.ts";
import CopyKeyPlugin from "../plugins/ui/copy-key/src/browser.tsx";

function stubContext(): { context: UiComponentContext; buttons: Record<string, unknown>[] } {
  const buttons: Record<string, unknown>[] = [];
  const context = {
    instanceId: "copy-key-test",
    componentId: "ui.copy-key",
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
    hasReactComponent: (id: string) => id === "ui.button",
    component: (id: string) => {
      if (id !== "ui.button") throw new Error(`unexpected component ${id}`);
      return (p: Record<string, unknown>) => {
        buttons.push(p);
        return createElement("button", {
          type: "button",
          "aria-label": p["aria-label"],
          title: p.title,
          "data-testid": p["data-testid"],
          "data-copy": p.copyValue,
          ...(p.hidden !== undefined ? { hidden: p.hidden } : {}),
          ...(p["aria-hidden"] !== undefined ? { "aria-hidden": p["aria-hidden"] } : {}),
          ...(p["data-state"] !== undefined ? { "data-state": p["data-state"] } : {}),
          ...(p["data-custom"] !== undefined ? { "data-custom": p["data-custom"] } : {}),
          ...(p.className !== undefined ? { className: p.className } : {}),
        });
      };
    },
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
  } as unknown as UiComponentContext;
  return { context, buttons };
}

test("ui.copy-key shows the reading value and copies the full value through ui.button", () => {
  const { context, buttons } = stubContext();
  const props: UiCopyKeyProps = { value: "ADR-0008", full: "ADR-0008/full", label: "Identifier" };
  const html = renderToStaticMarkup(createElement(CopyKeyPlugin, { context, props }));
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-testid="copy-key-ADR-0008"');
  expect(html).toContain('data-copy="ADR-0008/full"');
  expect(html).toContain('aria-label="Copy Identifier"');
  expect(buttons[0]?.copyValue).toBe("ADR-0008/full");
});

test("ui.copy-key icon-only renders just the shared copy button with localized label", () => {
  const { context, buttons } = stubContext();
  const props: UiCopyKeyProps = { value: "ADR-0008", label: "Identifier", iconOnly: true };
  const html = renderToStaticMarkup(createElement(CopyKeyPlugin, { context, props }));
  expect(html).toBe(
    '<button type="button" aria-label="Copy Identifier" title="Copy Identifier" data-testid="copy-key-ADR-0008" data-copy="ADR-0008"></button>',
  );
  expect(buttons[0]?.copyValue).toBe("ADR-0008");
});

test("ui.copy-key defaults copy value to the displayed value and supports a generic label", () => {
  const { context } = stubContext();
  const html = renderToStaticMarkup(
    createElement(CopyKeyPlugin, { context, props: { value: "KEY-1", testId: "key-copy" } }),
  );
  expect(html).toContain('data-testid="key-copy"');
  expect(html).toContain('data-copy="KEY-1"');
  expect(html).toContain('aria-label="Copy key"');
});

test("ui.copy-key icon-only forwards html attributes to the copy button", () => {
  const { context, buttons } = stubContext();
  const props = {
    value: "ADR-0008",
    label: "Identifier",
    iconOnly: true,
    hidden: true,
    "aria-hidden": "true",
    "aria-label": "Copy identifier",
    "data-state": "ready",
    "data-custom": "custom-value",
    "data-testid": "custom-copy",
    className: "extra-copy",
  } as unknown as UiCopyKeyProps;
  const html = renderToStaticMarkup(createElement(CopyKeyPlugin, { context, props }));
  expect(html).toContain('<button type="button"');
  expect(html).toContain('hidden=""');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('aria-label="Copy identifier"');
  expect(html).toContain('data-state="ready"');
  expect(html).toContain('data-custom="custom-value"');
  expect(html).toContain('data-testid="custom-copy"');
  expect(html).toContain('class="extra-copy"');
  expect(html).not.toContain("<span");
  expect(buttons[0]?.hidden).toBe(true);
  expect(buttons[0]?.["aria-hidden"]).toBe("true");
  expect(buttons[0]?.["data-state"]).toBe("ready");
  expect(buttons[0]?.["data-custom"]).toBe("custom-value");
});

test("ui.copy-key wrapper keeps html attributes on the span, not the copy button", () => {
  const { context, buttons } = stubContext();
  const props = {
    value: "ADR-0008",
    hidden: true,
    "aria-hidden": "true",
    "data-state": "ready",
  } as unknown as UiCopyKeyProps;
  const html = renderToStaticMarkup(createElement(CopyKeyPlugin, { context, props }));
  expect(html).toContain('class="ui-copy-key');
  expect(html).toContain('hidden=""');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('data-state="ready"');
  expect(buttons[0]?.hidden).toBeUndefined();
  expect(buttons[0]?.["aria-hidden"]).toBeUndefined();
  expect(buttons[0]?.["data-state"]).toBeUndefined();
});
