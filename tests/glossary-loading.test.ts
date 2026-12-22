import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import {
  GLOSSARY_BINDINGS,
  GLOSSARY_OPS,
  GLOSSARY_SCHEMA_REPLY,
  GLOSSARY_WIDGETS,
  makeGlossaryI18n,
} from "../test-support/glossary-ui-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const TERMS = [
  { id: "id-kernel", identifier: "T-1", name: "Kernel", definition: "Minimal core", status: "active" },
  { id: "id-plugin", identifier: "T-2", name: "Plugin", definition: "Extension unit", status: "deprecated" },
];
const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });
const buttonByText = (root: ParentNode, re: RegExp) =>
  [...root.querySelectorAll("button")].find((b) => re.test(b.textContent));

function makeContext(invoke: (name: string, input: unknown) => Promise<unknown>) {
  const slots = loadSlots(
    GLOSSARY_WIDGETS.map(([componentId, render], i) => ({
      slot: "component",
      version: "1.0.0",
      framework: "react",
      url: `/gl-load-${String(i)}.js`,
      componentId,
      render,
    })),
  );
  const extra = { route: ["glossary"], pages: [], reload: () => undefined };
  const base = buildRootContext(
    slots,
    "view.glossary",
    { operations: GLOSSARY_OPS, signal: new AbortController().signal },
    invoke,
    extra,
  );
  return { slots, ctx: { ...base, props: { glossary: GLOSSARY_BINDINGS } } };
}

async function mountGlossary(
  hash: string,
  lang: "ru" | "en",
  invoke: (name: string, input: unknown) => Promise<unknown>,
) {
  history.replaceState(null, "", hash);
  installLocalization(makeGlossaryI18n(lang));
  const { slots, ctx } = makeContext(invoke);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("view.glossary"), { glossary: GLOSSARY_BINDINGS }),
      ),
    );
    await new Promise((r) => setTimeout(r, 15));
  });
  return {
    host,
    stop: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      history.replaceState(null, "", "#glossary");
      installLocalization(undefined);
    },
  };
}

void test("glossary accepts array list response alongside { items, total }", async () => {
  const view = await mountGlossary("#glossary", "en", (name) =>
    Promise.resolve(
      name === "glossary-term.list" ? TERMS : name === "glossary-term.schema" ? GLOSSARY_SCHEMA_REPLY : {},
    ),
  );
  try {
    assert.ok(view.host.textContent.includes("Kernel"));
    assert.ok(view.host.textContent.includes("Minimal core"));
    assert.ok(view.host.textContent.includes("Plugin"));
    assert.ok(view.host.textContent.includes("2"));
    assert.doesNotMatch(view.host.textContent, /not available in this workspace/i);
  } finally {
    await view.stop();
  }
});

async function assertSchemaRecovery(hash: string) {
  let failSchema = true;
  const calls: string[] = [];
  const view = await mountGlossary(hash, "en", (name) => {
    calls.push(name);
    if (name === "glossary-term.list") return Promise.resolve({ items: TERMS, total: TERMS.length });
    if (name === "glossary-term.schema")
      return failSchema ? Promise.reject(new Error("down")) : Promise.resolve(GLOSSARY_SCHEMA_REPLY);
    return Promise.resolve({});
  });
  try {
    const [createBtn, retryBtn] = [buttonByText(view.host, /\+ Create/), buttonByText(view.host, /^Retry$/)];
    assert.ok(createBtn && retryBtn);
    assert.equal(createBtn.disabled, true);
    assert.match(view.host.textContent, /Could not load glossary field metadata/);
    assert.equal(view.host.textContent.includes("id-kernel"), false);
    assert.equal(calls.includes("glossary-term.create"), false);
    failSchema = false;
    await SharedReact.act(async () => {
      retryBtn.click();
      await new Promise((r) => setTimeout(r, 15));
    });
    await flush();
    assert.equal(createBtn.disabled, false);
    assert.ok(view.host.textContent.includes("Kernel") && view.host.textContent.includes("Active"));
    if (hash === "#glossary") {
      await SharedReact.act(() => {
        createBtn.click();
      });
      assert.ok(document.body.querySelectorAll("form input").length >= 2);
    }
  } finally {
    await view.stop();
  }
}

void test("glossary handles unavailable schema with retry and gates creation until metadata loads", async () => {
  await assertSchemaRecovery("#glossary");
  await assertSchemaRecovery("#glossary?view=board");
});

void test("glossary treats empty schema response as unavailable metadata and disables creation", async () => {
  const view = await mountGlossary("#glossary", "ru", (name) =>
    Promise.resolve(name === "glossary-term.list" ? { items: TERMS, total: TERMS.length } : {}),
  );
  try {
    const createBtn = buttonByText(view.host, /\+ Создать/);
    assert.ok(createBtn);
    assert.equal(createBtn.disabled, true);
    assert.match(view.host.textContent, /Не удалось загрузить описание полей глоссария/);
    assert.ok(buttonByText(view.host, /^Повторить$/));
  } finally {
    await view.stop();
  }
});
