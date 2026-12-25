import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import CodeFrame from "../plugins/ui/code-frame/src/browser.tsx";
import SyntaxToken from "../plugins/ui/syntax-token/src/browser.tsx";
import TechnicalText from "../plugins/ui/technical-text/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";
import { renderComponent as render } from "./ui-text-support.ts";

void test("ui.syntax-token exposes kind classes and font styles", async () => {
  const view = await render(SyntaxToken as UiReactComponent, {
    kind: "keyword",
    fontStyle: 7,
    children: "const",
  });
  try {
    const root = view.host.querySelector<HTMLElement>("span.ui-syntax-token");
    assert.ok(root);
    assert.equal(root.dataset.kind, "keyword");
    assert.equal(root.textContent, "const");
    for (const cls of ["shiki-token", "tok-keyword", "italic", "font-semibold", "underline"])
      assert.match(root.className, new RegExp(cls));
  } finally {
    await view.cleanup();
  }
});

void test("ui.technical-text handles inline, surface and wrap modes", async () => {
  const block = await render(TechnicalText as UiReactComponent, { surface: true, wrap: false, children: "a\nb" });
  try {
    const pre = block.host.querySelector<HTMLElement>("pre.ui-technical-text");
    assert.ok(pre);
    assert.match(pre.className, /whitespace-pre /);
    assert.match(pre.className, /overflow-x-auto/);
    assert.match(pre.className, /bg-\[var\(--surface-code\)\]/);
  } finally {
    await block.cleanup();
  }
  const inline = await render(TechnicalText as UiReactComponent, { inline: true, children: "value" });
  try {
    const code = inline.host.querySelector<HTMLElement>("code.ui-technical-text");
    assert.ok(code);
    assert.equal(code.textContent, "value");
    assert.match(code.className, /whitespace-pre-wrap/);
  } finally {
    await inline.cleanup();
  }
});

void test("ui.code-frame renders numbered lines and header actions", async () => {
  const view = await render(CodeFrame as UiReactComponent, {
    title: "JSON",
    language: "json",
    code: '{\n  "a": 1\n}',
    startLine: 4,
    actions: SharedReact.createElement("button", { type: "button" }, "Copy"),
  });
  try {
    const root = view.host.querySelector<HTMLElement>("div.ui-code-frame");
    assert.ok(root);
    assert.equal(root.dataset.language, "json");
    assert.equal(root.querySelector(".ui-code-frame-title")?.textContent, "JSON");
    assert.equal(root.querySelector(".ui-code-frame-actions button")?.textContent, "Copy");
    const [first, second, third] = [...root.querySelectorAll<HTMLElement>(".ui-code-frame-line")];
    assert.ok(first);
    assert.ok(second);
    assert.ok(third);
    assert.equal(first.querySelector(".ui-code-frame-number")?.textContent, "4");
    assert.equal(second.querySelector(".ui-code-frame-content")?.textContent, '  "a": 1');
    assert.equal(third.querySelector(".ui-code-frame-number")?.textContent, "6");
  } finally {
    await view.cleanup();
  }
});

void test("ui.code-frame renders custom line tones without numbers", async () => {
  const custom = await render(CodeFrame as UiReactComponent, {
    lineNumbers: false,
    lines: [{ text: "+added", tone: "added", number: 9 }, "plain"],
  });
  try {
    const [first, second] = [...custom.host.querySelectorAll<HTMLElement>(".ui-code-frame-line")];
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.dataset.tone, "added");
    assert.equal(first.querySelector(".ui-code-frame-content")?.textContent, "+added");
    assert.equal(first.querySelector(".ui-code-frame-number"), null);
    assert.equal(second.querySelector(".ui-code-frame-content")?.textContent, "plain");
  } finally {
    await custom.cleanup();
  }
});
