import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import MetadataLine from "../plugins/ui/metadata-line/src/browser.tsx";
import Stack from "../plugins/ui/stack/src/browser.tsx";
import Text from "../plugins/ui/text/src/browser.tsx";
import Typography from "../plugins/ui/typography/src/browser.tsx";
import { renderComponent as render } from "./ui-text-support.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

void test("ui.stack renders flex layout, spacing and flags", async () => {
  const view = await render(Stack as UiReactComponent, {
    gap: 0.5,
    gapX: 1.5,
    gapY: 5,
    full: true,
    padding: { bottom: 5 },
    space: { top: 1.5, bottom: 6 },
    children: "Body",
  });
  try {
    const root = view.host.querySelector<HTMLElement>("div.ui-stack");
    assert.ok(root);
    assert.equal(root.textContent, "Body");
    assert.match(root.className, /flex flex-col/);
    for (const cls of ["gap-0.5", "gap-x-1.5", "gap-y-5", "pb-5", "mt-1.5", "mb-6", "w-full"])
      assert.match(root.className, new RegExp(cls));
  } finally {
    await view.cleanup();
  }
  const row = await render(Stack as UiReactComponent, { row: true, wrap: true, gapX: 3, align: "center" });
  try {
    const root = row.host.querySelector<HTMLElement>("div.ui-stack");
    assert.ok(root);
    assert.match(root.className, /flex-row/);
    assert.match(root.className, /flex-wrap/);
    assert.match(root.className, /gap-x-3/);
    assert.match(root.className, /items-center/);
  } finally {
    await row.cleanup();
  }
});

void test("ui.stack renders page layout and unstyled markup", async () => {
  const page = await render(Stack as UiReactComponent, { layout: "page", id: "page-stack" });
  try {
    const root = page.host.querySelector<HTMLElement>("#page-stack");
    assert.ok(root);
    assert.match(root.className, /grid/);
    assert.match(root.className, /gap-4/);
  } finally {
    await page.cleanup();
  }
  const plain = await render(Stack as UiReactComponent, { unstyled: true, id: "plain-stack", children: "Raw" });
  try {
    const root = plain.host.querySelector<HTMLElement>("#plain-stack");
    assert.ok(root);
    assert.equal(root.className, "");
    assert.equal(root.textContent, "Raw");
  } finally {
    await plain.cleanup();
  }
});

void test("ui.stack steps layout numbers rendered children in order", async () => {
  const view = await render(Stack as UiReactComponent, {
    layout: "steps",
    "data-testid": "step-list",
    children: [
      SharedReact.createElement("div", { key: "first" }, "Connect"),
      SharedReact.createElement("div", { key: "second" }, "Verify"),
    ],
  });
  try {
    const root = view.host.querySelector<HTMLElement>("ol.ui-stack-steps[data-testid=step-list]");
    assert.ok(root);
    const steps = [...root.querySelectorAll<HTMLElement>(":scope > li.ui-stack-step")];
    assert.equal(steps.length, 2);
    assert.deepEqual(
      steps.map((step) => step.querySelector(".ui-stack-step-number")?.textContent),
      ["01", "02"],
    );
    assert.deepEqual(
      steps.map((step) => step.querySelector(".ui-stack-step-content")?.textContent),
      ["Connect", "Verify"],
    );
  } finally {
    await view.cleanup();
  }
});

void test("ui.text applies tone, size, emphasis and layout flags", async () => {
  const view = await render(Text as UiReactComponent, {
    tone: "muted",
    size: "meta",
    mono: true,
    breakAll: true,
    tabular: true,
    pushed: true,
    children: "abc",
  });
  try {
    const root = view.host.querySelector<HTMLElement>("span.ui-text");
    assert.ok(root);
    assert.equal(root.textContent, "abc");
    for (const cls of ["text-muted", "text-meta", "font-mono", "break-all", "tabular-nums", "ml-auto"])
      assert.match(root.className, new RegExp(cls));
  } finally {
    await view.cleanup();
  }
  const secondary = await render(Text as UiReactComponent, {
    tone: "secondary",
    small: true,
    block: true,
    space: { top: 1.5, bottom: 6 },
  });
  try {
    const root = secondary.host.querySelector<HTMLElement>("span.ui-text");
    assert.ok(root);
    for (const cls of ["text-secondary", "text-small", "block", "mt-1.5", "mb-6"])
      assert.match(root.className, new RegExp(cls));
  } finally {
    await secondary.cleanup();
  }
});

void test("ui.typography picks semantic tags and renders its path", async () => {
  const title = await render(Typography as UiReactComponent, {
    variant: "page-title",
    path: "catalog / task",
    children: "Title",
  });
  try {
    const h1 = title.host.querySelector<HTMLElement>("h1.ui-typography");
    assert.ok(h1);
    assert.match(h1.className, /text-title/);
    assert.equal(h1.textContent, "Titlecatalog / task");
    assert.equal(h1.querySelector("[data-testid=page-path]")?.textContent, "catalog / task");
  } finally {
    await title.cleanup();
  }
  const section = await render(Typography as UiReactComponent, {
    variant: "section-title",
    tone: "secondary",
    emphasis: true,
    children: "Section",
  });
  try {
    const h2 = section.host.querySelector<HTMLElement>("h2.ui-typography");
    assert.ok(h2);
    assert.match(h2.className, /text-h2/);
    assert.match(h2.className, /text-secondary/);
    assert.match(h2.className, /font-medium/);
  } finally {
    await section.cleanup();
  }
  const fallback = await render(Typography as UiReactComponent, { variant: "unknown", children: "Body" });
  try {
    assert.ok(fallback.host.querySelector("p.ui-typography.text-body"));
  } finally {
    await fallback.cleanup();
  }
});

void test("ui.inline-content parses inline markup and honors tag and size", async () => {
  const view = await render(InlineContent as UiReactComponent, {
    source: "Use `foo` and **bold** plus *em* and _alt_; keep ui_component_id",
    size: "small",
  });
  try {
    const root = view.host.querySelector<HTMLElement>("span.ui-inline-content");
    assert.ok(root);
    assert.match(root.className, /text-small/);
    assert.equal(root.querySelector("code.ui-inline-code")?.textContent, "foo");
    assert.equal(root.querySelector("strong")?.textContent, "bold");
    assert.deepEqual(
      [...root.querySelectorAll("em")].map((node) => node.textContent),
      ["em", "alt"],
    );
    assert.match(root.textContent, /keep ui_component_id/);
  } finally {
    await view.cleanup();
  }
  const block = await render(InlineContent as UiReactComponent, {
    as: "div",
    size: "meta",
    children: "Plain",
  });
  try {
    const root = block.host.querySelector<HTMLElement>("div.ui-inline-content");
    assert.ok(root);
    assert.equal(root.textContent, "Plain");
    assert.match(root.className, /text-meta/);
  } finally {
    await block.cleanup();
  }
});

void test("ui.inline-content cleans escapes, codespans, links, del, images and heading prefix", async () => {
  const preview = await render(InlineContent as UiReactComponent, {
    source: "## ADR auth\\_\\* `#889` `Map` ~~old~~ [doc](https://example.com) ![alt](x.png)",
  });
  try {
    const root = preview.host.querySelector<HTMLElement>("span.ui-inline-content");
    assert.ok(root);
    assert.equal(root.textContent, "ADR auth_* #889 Map old doc alt");
    assert.deepEqual(
      [...root.querySelectorAll("code.ui-inline-code")].map((node) => node.textContent),
      ["#889", "Map"],
    );
    assert.equal(root.querySelector("del")?.textContent, "old");
    assert.equal(root.querySelector("a"), null);
    assert.equal(root.querySelector("img"), null);
  } finally {
    await preview.cleanup();
  }
});

void test("ui.metadata-line renders items, children and its empty state", async () => {
  const view = await render(MetadataLine as UiReactComponent, {
    items: [
      { label: "Type", value: "Task" },
      { label: "", value: "42" },
    ],
    children: "Copy",
  });
  try {
    const root = view.host.querySelector<HTMLElement>(".ui-metadata-line");
    assert.ok(root);
    assert.equal(root.getAttribute("data-testid"), null);
    assert.match(root.className, /ui-metadata-line/);
    assert.equal(root.querySelectorAll(".ui-metadata-line-item").length, 2);
    assert.equal(root.textContent, "Type Task42Copy");
  } finally {
    await view.cleanup();
  }
  const custom = await render(MetadataLine as UiReactComponent, {
    "data-testid": "meta",
    items: [{ label: "A", value: 1 }],
  });
  try {
    assert.equal(custom.host.querySelector("[data-testid=meta]")?.textContent, "A 1");
  } finally {
    await custom.cleanup();
  }
  const empty = await render(MetadataLine as UiReactComponent, {});
  try {
    assert.equal(empty.host.innerHTML, "");
  } finally {
    await empty.cleanup();
  }
});
