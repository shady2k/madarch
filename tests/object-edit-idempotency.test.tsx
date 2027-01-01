import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";
import type { LoadedObjectModel } from "../plugins/page/object/src/model.ts";
import { ObjectEditForm } from "../plugins/page/object/src/object-edit.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (activeRoots.length) activeRoots.pop()?.unmount();
  document.body.innerHTML = "";
});

const str = (v: unknown): string => (typeof v === "string" ? v : "");

let lastInputOnChange: ((event: { readonly target: { readonly value: string } }) => void) | undefined;

function makeStubs(): Record<string, UiComponentType> {
  return {
    "ui.card": (p: Record<string, unknown>) => createElement("div", { "data-card": str(p.title) }, p.content as never),
    "ui.form": (p: Record<string, unknown>) =>
      createElement("form", { onSubmit: p.onSubmit as (e: Event) => void }, p.children as never),
    "ui.alert": (p: Record<string, unknown>) =>
      createElement("div", { role: "alert", "data-variant": str(p.variant) }, str(p.children)),
    "ui.field-label": (p: Record<string, unknown>) => createElement("label", null, p.children as never),
    "ui.input": (p: Record<string, unknown>) => {
      lastInputOnChange = p.onChange as typeof lastInputOnChange;
      return createElement("input", {
        type: str(p.type) || "text",
        value: str(p.value),
        disabled: Boolean(p.disabled),
        onChange: p.onChange as never,
      });
    },
    "ui.textarea": (p: Record<string, unknown>) =>
      createElement("textarea", { value: str(p.value), disabled: Boolean(p.disabled), onChange: p.onChange as never }),
    "ui.button": (p: Record<string, unknown>) =>
      createElement(
        "button",
        { type: str(p.type) || "button", disabled: Boolean(p.disabled), onClick: p.onClick as never },
        str(p.children),
      ),
  };
}

function makeLoaded(id: string, revision = 2, title = "Original title"): LoadedObjectModel {
  return {
    prefix: "item",
    binding: {
      owner: "item",
      listOperation: "item.list",
      schemaOperation: "item.schema",
      detailOperation: "item.get",
      idField: "id",
      inputField: "id",
      collection: { space: "work", label: "Items", columns: ["title"], locales: { en: { "field-title": "Title" } } },
    },
    model: { ref: { entityKind: "item", id }, title, revision, sections: [] },
    rawSchema: {
      entityType: "item",
      kind: "item",
      titleField: "title",
      fieldRules: { title: { type: "text" } },
      fields: ["title"],
    },
    rawEntity: { id, entityType: "item", version: revision, title },
    translation: {
      contentLanguage: "en",
      targetLang: null,
      overlayRevision: 0,
      rawEntries: {},
      entries: {},
      states: {},
    },
  } as unknown as LoadedObjectModel;
}

function makeCtx(invoke: UiComponentContext["invoke"]): UiComponentContext {
  const stubs = makeStubs();
  return {
    instanceId: "obj-edit-test",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke,
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: <P extends object>(id: string) => stubs[id] as UiComponentType<P>,
  };
}

function mountForm(ctx: UiComponentContext, loaded: LoadedObjectModel, onSaved: () => void, onNewIntent?: () => void) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  const render = (nextLoaded: LoadedObjectModel) => {
    act(() => {
      root.render(
        createElement(ObjectEditForm, {
          context: ctx,
          loaded: nextLoaded,
          onCancel: () => {},
          onSaved,
          ...(onNewIntent ? { onNewIntent } : {}),
          plain: true,
        }),
      );
    });
  };
  render(loaded);
  return {
    host,
    root,
    render,
    input: host.querySelector("input") as HTMLInputElement,
    form: host.querySelector("form") as HTMLFormElement,
  };
}

function setInputValue(_input: HTMLInputElement, value: string) {
  act(() => {
    lastInputOnChange?.({ target: { value } });
  });
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

const findButton = (host: HTMLElement, text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text);

function makeLostCommitServer(initialVersion = 2) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const receipts = new Map<string, { outcome: "committed"; entity: { id: string; version: number; title: string } }>();
  let version = initialVersion;
  let title = "Original title";
  let effects = 0;
  let loseNext = true;
  const invoke: UiComponentContext["invoke"] = (op, rawInput) => {
    const input = rawInput as Record<string, unknown>;
    calls.push({ op, input });
    const key = String(input.requestId);
    const existing = receipts.get(key);
    if (existing) return Promise.resolve(existing);
    if (input.expectedVersion !== version) return Promise.resolve({ outcome: "rolled_back", conflict: "version" });
    effects += 1;
    version += 1;
    const nextTitle = (input.patch as Record<string, unknown>).title;
    if (typeof nextTitle === "string") title = nextTitle;
    const receipt = { outcome: "committed" as const, entity: { id: String(input.id), version, title } };
    receipts.set(key, receipt);
    if (loseNext) {
      loseNext = false;
      return Promise.reject(new Error("connection lost after commit"));
    }
    return Promise.resolve(receipt);
  };
  return { calls, invoke, effects: () => effects, version: () => version, title: () => title };
}

function expectUnknownBanner(host: HTMLElement, input: HTMLInputElement) {
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"][data-variant="problem"]')).toBeNull();
  expect(input.disabled).toBe(true);
  expect(findButton(host, "Retry save")).toBeDefined();
  expect(findButton(host, "Reload for new edit")).toBeDefined();
}

test("lost commit response preserves immutable envelope and recovers single receipt", async () => {
  const server = makeLostCommitServer();
  let savedCount = 0;
  const { host, input, form } = mountForm(makeCtx(server.invoke), makeLoaded("i-lost", 2), () => {
    savedCount += 1;
  });

  setInputValue(input, "Updated title");
  await submitForm(form);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(0);
  const [firstCall] = server.calls;
  if (!firstCall) throw new Error("expected first call");
  expect(Object.isFrozen(firstCall.input)).toBe(true);
  expect(Object.isFrozen(firstCall.input.patch)).toBe(true);
  expectUnknownBanner(host, input);

  setInputValue(input, "Should be ignored");
  await submitForm(form);
  const [, secondCall] = server.calls;
  if (!secondCall) throw new Error("expected retry call");
  expect(secondCall.op).toBe(firstCall.op);
  expect(secondCall.input).toBe(firstCall.input);
  expect(secondCall.input.requestId).toBe(firstCall.input.requestId);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(1);
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
});

function makeDelayedLossCtx(server: ReturnType<typeof makeLostCommitServer>) {
  let rejectTransport: ((err: Error) => void) | undefined;
  let firstAttempt = true;
  const ctx = makeCtx((op, rawInput, signal) => {
    if (!firstAttempt) return server.invoke(op, rawInput, signal);
    firstAttempt = false;
    void server.invoke(op, rawInput, signal).catch(() => {});
    return new Promise((_resolve, reject) => {
      rejectTransport = reject;
    });
  });
  return {
    ctx,
    failTransport: () => {
      rejectTransport?.(new Error("transport lost"));
    },
  };
}

test("closing and reopening while save is in flight preserves original key until unknown retry", async () => {
  const server = makeLostCommitServer();
  const delayed = makeDelayedLossCtx(server);
  let savedCount = 0;
  const onSaved = () => {
    savedCount += 1;
  };
  const first = mountForm(delayed.ctx, makeLoaded("i-inflight-close", 2), onSaved);
  setInputValue(first.input, "In-flight edit");
  act(() => {
    first.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(server.effects()).toBe(1);
  act(() => {
    first.root.unmount();
  });

  const reopened = mountForm(delayed.ctx, makeLoaded("i-inflight-close", 2), onSaved);
  expect(reopened.input.disabled).toBe(true);
  expect(findButton(reopened.host, "Saving…")).toBeDefined();
  expect(reopened.host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  await submitForm(reopened.form);
  expect(server.calls.length).toBe(1);

  await act(async () => {
    delayed.failTransport();
    await Promise.resolve();
    await Promise.resolve();
  });
  expectUnknownBanner(reopened.host, reopened.input);
  await submitForm(reopened.form);
  expect(server.calls[1]?.input).toBe(server.calls[0]?.input);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(1);
});

test("unknown envelope survives unmount and remount until retry recovers receipt", async () => {
  const server = makeLostCommitServer();
  const ctx = makeCtx(server.invoke);
  let savedCount = 0;
  const first = mountForm(ctx, makeLoaded("i-close", 2), () => {
    savedCount += 1;
  });
  setInputValue(first.input, "Saved before close");
  await submitForm(first.form);
  expectUnknownBanner(first.host, first.input);
  const [firstCall] = server.calls;
  if (!firstCall) throw new Error("expected first call");

  act(() => {
    first.root.unmount();
  });
  const reopened = mountForm(ctx, makeLoaded("i-close", 2), () => {
    savedCount += 1;
  });
  expectUnknownBanner(reopened.host, reopened.input);
  expect(reopened.input.value).toBe("Saved before close");
  await submitForm(reopened.form);
  const [, retryCall] = server.calls;
  if (!retryCall) throw new Error("expected retry call after reopen");
  expect(retryCall.input).toBe(firstCall.input);
  expect(retryCall.input.requestId).toBe(firstCall.input.requestId);
  expect(server.effects()).toBe(1);
  expect(savedCount).toBe(1);
});

test("new intent after committed lost response reloads version and succeeds with new key", async () => {
  const server = makeLostCommitServer(2);
  let reloadCalls = 0;
  let savedCount = 0;
  const onSaved = () => {
    savedCount += 1;
  };
  const onReload = () => {
    reloadCalls += 1;
    view.render(makeLoaded("i-new-intent", server.version(), server.title()));
  };
  const view = mountForm(makeCtx(server.invoke), makeLoaded("i-new-intent", 2), onSaved, onReload);

  setInputValue(view.input, "First edit");
  await submitForm(view.form);
  expect(server.version()).toBe(3);
  expectUnknownBanner(view.host, view.input);
  const btn = findButton(view.host, "Reload for new edit");
  if (!btn) throw new Error("expected reload button");
  act(() => {
    btn.click();
  });
  expect(reloadCalls).toBe(1);
  expect(view.host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  expect(view.input.disabled).toBe(false);
  setInputValue(view.input, "Second edit");
  await submitForm(view.form);
  expect(server.calls[1]?.input.expectedVersion).toBe(3);
  expect(server.calls[1]?.input.requestId).not.toBe(server.calls[0]?.input.requestId);
  expect(server.effects()).toBe(2);
  expect(server.version()).toBe(4);
  expect(savedCount).toBe(1);
});

test("rolled_back shows conflict while HTTP 403 rejected shows update-failed", async () => {
  const rbCtx = makeCtx(() => Promise.resolve({ outcome: "rolled_back", conflict: "version" }));
  const rb = mountForm(rbCtx, makeLoaded("i-rollback", 2), () => {});
  setInputValue(rb.input, "Conflicted edit");
  await submitForm(rb.form);
  expect(rb.host.querySelector('[role="alert"][data-variant="problem"]')?.textContent).toContain("modified");

  const deniedCtx = makeCtx(() => Promise.reject(Object.assign(new Error("forbidden"), { status: 403 })));
  const denied = mountForm(deniedCtx, makeLoaded("i-403", 2), () => {});
  setInputValue(denied.input, "Denied edit");
  await submitForm(denied.form);
  const msg = denied.host.querySelector('[role="alert"][data-variant="problem"]')?.textContent;
  expect(msg).toContain("Failed to save changes.");
  expect(msg).not.toContain("modified");
});
