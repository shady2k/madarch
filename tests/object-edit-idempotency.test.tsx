import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";
import ObjectPage from "../plugins/page/object/src/browser.tsx";
import { CreateRecordForm } from "../plugins/page/object/src/list-create.tsx";
import { RelationsEditor } from "../plugins/page/object/src/relations-editor.tsx";
import type { LoadedObjectModel } from "../plugins/page/object/src/model.ts";
import { ObjectEditForm, usePendingEditStore, type PendingEditStore } from "../plugins/page/object/src/object-edit.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (activeRoots.length) activeRoots.pop()?.unmount();
  document.body.innerHTML = "";
});

const str = (v: unknown): string => (typeof v === "string" ? v : "");

let lastInputOnChange: ((event: { readonly target: { readonly value: string } }) => void) | undefined;
let lastDialogOnOpenChange: ((open: boolean) => void) | undefined;

function makeLayoutStubs(): Record<string, UiComponentType> {
  return {
    "ui.entity-page": (p: Record<string, unknown>) => {
      const aside = p.asideDisclosure as { readonly renderHeader?: (trailing: unknown) => ReactElement } | undefined;
      return createElement(
        "main",
        null,
        aside?.renderHeader?.(null) ?? null,
        p.document as ReactElement,
        p.relations as ReactElement,
      );
    },
    "ui.page-loading": () => createElement("p", null, "loading"),
    "ui.page-header": (p: Record<string, unknown>) =>
      createElement("header", null, str(p.title), p.actions as ReactElement),
    "ui.breadcrumb": () => createElement("nav", null, "bc"),
    "ui.definition-list": () => createElement("dl", null),
    "ui.disclosure": (p: Record<string, unknown>) => createElement("details", null, p.children as ReactElement),
    "ui.detail-inspector": (p: Record<string, unknown>) => createElement("div", null, p.form as ReactElement),
    "ui.dialog": (p: Record<string, unknown>) => {
      lastDialogOnOpenChange = p.onOpenChange as typeof lastDialogOnOpenChange;
      return createElement(
        "div",
        { "data-dialog": str(p.title) },
        p.trigger as ReactElement,
        p.open ? (p.children as ReactElement) : null,
      );
    },
  };
}

function makeStubs(): Record<string, UiComponentType> {
  return {
    ...makeLayoutStubs(),
    "ui.card": (p: Record<string, unknown>) => createElement("div", { "data-card": str(p.title) }, p.content as never),
    "ui.form": (p: Record<string, unknown>) =>
      createElement("form", { onSubmit: p.onSubmit as (e: Event) => void }, p.children as never),
    "ui.form-layout": (p: Record<string, unknown>) => createElement("div", null, p.children as never),
    "ui.form-actions": (p: Record<string, unknown>) => createElement("div", null, p.children as never),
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

function makePageOps(): OperationDescriptor[] {
  const collection = {
    space: "work",
    label: "Items",
    columns: ["title"],
    locales: { en: { "field-title": "Title" } },
    schemaOperation: "item.schema",
    detail: { operation: "item.get", idField: "id", inputField: "id", entityField: "entity" },
  };
  return [
    { name: "item.list", owner: "item", description: "list", entityKind: "item", collection },
    { name: "item.schema", owner: "item", description: "schema", entityKind: "item" },
    { name: "item.get", owner: "item", description: "get", entityKind: "item" },
    { name: "item.update", owner: "item", description: "update", entityKind: "item" },
  ];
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

function makeCtx(invoke: UiComponentContext["invoke"], extra?: Partial<UiComponentContext>): UiComponentContext {
  const stubs = makeStubs();
  return {
    instanceId: "obj-edit-test",
    componentId: "page.object",
    operations: makePageOps(),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke,
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: <P extends object>(id: string) => (stubs[id] ?? (() => null)) as UiComponentType<P>,
    ...extra,
  };
}

function mountForm(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  onSaved: () => void,
  onNewIntent?: () => void,
  store?: PendingEditStore,
) {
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
          ...(store ? { pendingEdits: store } : {}),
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

async function mountObjectPage(ctx: UiComponentContext) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  await act(async () => {
    root.render(createElement(ObjectPage, { context: ctx }));
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
  });
  return { host, root };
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

const flushMicrotasks = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
  });
};

const findButton = (host: HTMLElement, text: string) =>
  Array.from(host.querySelectorAll("button")).find((b) => b.textContent === text);

const TEST_ITEM_SCHEMA = {
  entityType: "item",
  kind: "item",
  titleField: "title",
  fieldRules: { title: { type: "text" } },
  fields: ["title"],
};

function readOpResponse(op: string, rawInput: unknown, textReads: unknown[], version: number, title: string) {
  if (op === "item.schema") return Promise.resolve(TEST_ITEM_SCHEMA);
  if (op === "item.get") return Promise.resolve({ entity: { id: "i-page", entityType: "item", version, title } });
  if (op === "graph.text") {
    textReads.push(rawInput);
    return Promise.resolve({ fragments: [{ id: "frag-1", text: title }] });
  }
  return undefined;
}

function makeLostCommitServer(initialVersion = 2) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const textReads: unknown[] = [];
  const receipts = new Map<string, { outcome: "committed"; entity: { id: string; version: number; title: string } }>();
  let [version, title, effects, loseNext] = [initialVersion, "Original title", 0, true];
  const invoke: UiComponentContext["invoke"] = (op, rawInput) => {
    const read = readOpResponse(op, rawInput, textReads, version, title);
    if (read) return read;
    const input = rawInput as Record<string, unknown>;
    calls.push({ op, input });
    const existing = receipts.get(String(input.key));
    if (existing) return Promise.resolve(existing);
    const write = (input.writes as { input: Record<string, unknown> }[])[0]?.input;
    if (!write || write.expectedVersion !== version)
      return Promise.resolve({ outcome: "rolled_back", conflict: "version" });
    effects += 1;
    version += 1;
    const nextTitle = (write.patch as Record<string, unknown>).title;
    if (typeof nextTitle === "string") title = nextTitle;
    const receipt = { outcome: "committed" as const, entity: { id: String(write.id), version, title } };
    receipts.set(String(input.key), receipt);
    if (!loseNext) return Promise.resolve(receipt);
    loseNext = false;
    return Promise.reject(new Error("connection lost after commit"));
  };
  return { calls, textReads, invoke, effects: () => effects, version: () => version, title: () => title };
}

function expectUnknownBanner(host: HTMLElement, input: HTMLInputElement) {
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"][data-variant="problem"]')).toBeNull();
  expect(input.disabled).toBe(true);
  expect(findButton(host, "Retry save")).toBeDefined();
  expect(findButton(host, "Reload for new edit")).toBeDefined();
}

function makeDelayedPageCtx(server: ReturnType<typeof makeLostCommitServer>) {
  let rejectTransport: ((err: Error) => void) | undefined;
  let firstUpdate = true;
  const ctx = makeCtx(
    (op, rawInput, signal) => {
      if (op !== "graph.write" || !firstUpdate) return server.invoke(op, rawInput, signal);
      firstUpdate = false;
      void server.invoke(op, rawInput, signal).catch(() => {});
      return new Promise((_resolve, reject) => {
        rejectTransport = reject;
      });
    },
    { activeTarget: { kind: "object", ref: { entityKind: "item", id: "i-page" } } },
  );
  return {
    ctx,
    failTransport: () => {
      rejectTransport?.(new Error("transport lost"));
    },
  };
}

function toggleDialog(open: boolean) {
  act(() => {
    lastDialogOnOpenChange?.(open);
  });
}

test("ObjectPage dialog keeps inflight key across close/reopen and recovers single receipt", async () => {
  const server = makeLostCommitServer(2);
  const delayed = makeDelayedPageCtx(server);
  const { host } = await mountObjectPage(delayed.ctx);

  toggleDialog(true);
  setInputValue(host.querySelector("input") as HTMLInputElement, "Page edit");
  await submitForm(host.querySelector("form") as HTMLFormElement);
  expect(server.effects()).toBe(1);
  expect(server.version()).toBe(3);
  expect(server.textReads.length).toBe(1);

  toggleDialog(false);
  expect(host.querySelector("form")).toBeNull();
  toggleDialog(true);
  const reopenedInput = host.querySelector("input") as HTMLInputElement;
  const reopenedForm = host.querySelector("form") as HTMLFormElement;
  expect(reopenedInput.disabled).toBe(true);
  expect(findButton(host, "Saving…")).toBeDefined();
  expect(host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  await submitForm(reopenedForm);
  expect(server.calls.length).toBe(1);

  delayed.failTransport();
  await flushMicrotasks();
  expectUnknownBanner(host, reopenedInput);
  await submitForm(reopenedForm);
  await flushMicrotasks();
  expect(server.calls[1]?.input).toBe(server.calls[0]?.input);
  expect(server.textReads.length).toBe(1);
  expect(server.effects()).toBe(1);
  expect(server.version()).toBe(3);
});

test("new ObjectPage instance in another scope does not inherit pending edit", async () => {
  const server = makeLostCommitServer(2);
  const pageA = await mountObjectPage(
    makeCtx(server.invoke, {
      instanceId: "scope-a",
      activeTarget: { kind: "object", ref: { entityKind: "item", id: "i-page" } },
    }),
  );
  act(() => {
    lastDialogOnOpenChange?.(true);
  });
  setInputValue(pageA.host.querySelector("input") as HTMLInputElement, "Draft from scope A");
  await submitForm(pageA.host.querySelector("form") as HTMLFormElement);
  expectUnknownBanner(pageA.host, pageA.host.querySelector("input") as HTMLInputElement);
  act(() => {
    pageA.root.unmount();
  });

  const serverB = makeLostCommitServer(2);
  const pageB = await mountObjectPage(
    makeCtx(serverB.invoke, {
      instanceId: "scope-b",
      activeTarget: { kind: "object", ref: { entityKind: "item", id: "i-page" } },
    }),
  );
  act(() => {
    lastDialogOnOpenChange?.(true);
  });
  const inputB = pageB.host.querySelector("input") as HTMLInputElement;
  expect(pageB.host.querySelector('[role="alert"][data-variant="warning"]')).toBeNull();
  expect(inputB.disabled).toBe(false);
  expect(inputB.value).toBe("Original title");
});

function mountRemountHarness(ctx: UiComponentContext, onSaved: () => void) {
  let sharedStore: PendingEditStore | undefined;
  function Harness({ open }: { readonly open: boolean }) {
    const store = usePendingEditStore();
    sharedStore = store;
    if (!open) return null;
    return createElement(ObjectEditForm, {
      context: ctx,
      loaded: makeLoaded("i-close", 2),
      pendingEdits: store,
      onCancel: () => {},
      onSaved,
      plain: true,
    });
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  const renderOpen = (open: boolean) => {
    act(() => {
      root.render(createElement(Harness, { open }));
    });
  };
  renderOpen(true);
  return { host, renderOpen, hasStore: () => sharedStore !== undefined };
}

test("shared page-owned store keeps unknown envelope across form remount", async () => {
  const server = makeLostCommitServer();
  let savedCount = 0;
  const h = mountRemountHarness(makeCtx(server.invoke), () => {
    savedCount += 1;
  });
  setInputValue(h.host.querySelector("input") as HTMLInputElement, "Saved before close");
  await submitForm(h.host.querySelector("form") as HTMLFormElement);
  expect(h.hasStore()).toBe(true);
  h.renderOpen(false);
  h.renderOpen(true);
  expectUnknownBanner(h.host, h.host.querySelector("input") as HTMLInputElement);
  await submitForm(h.host.querySelector("form") as HTMLFormElement);
  expect(server.calls[1]?.input).toBe(server.calls[0]?.input);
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
  expect((server.calls[1]?.input.writes as { input: Record<string, unknown> }[])[0]?.input.expectedVersion).toBe(3);
  expect(server.calls[1]?.input.key).not.toBe(server.calls[0]?.input.key);
  expect(server.effects()).toBe(2);
  expect(server.version()).toBe(4);
  expect(savedCount).toBe(1);
});

test("rolled_back shows conflict while HTTP 403 rejected shows update-failed", async () => {
  const rbCtx = makeCtx(() => Promise.resolve({ outcome: "rolled_back", conflict: "version" }));
  const rb = mountForm(rbCtx, makeLoaded("i-rollback", 2), () => {});
  setInputValue(rb.input, "Conflicted edit");
  await submitForm(rb.form);
  expect(rb.host.querySelector('[role="alert"][data-variant="problem"]')?.textContent).toContain(
    "Another tab or user changed",
  );

  const deniedCtx = makeCtx((op) =>
    op === "graph.text"
      ? Promise.resolve({ fragments: [] })
      : Promise.reject(Object.assign(new Error("forbidden"), { status: 403 })),
  );
  const denied = mountForm(deniedCtx, makeLoaded("i-403", 2), () => {});
  setInputValue(denied.input, "Denied edit");
  await submitForm(denied.form);
  const msg = denied.host.querySelector('[role="alert"][data-variant="problem"]')?.textContent;
  expect(msg).toContain("Failed to save changes.");
  expect(msg).not.toContain("Another tab or user changed");
});

type WriteAction = "create" | "relation.link" | "relation.unlink";

function makeLostWrite(action: WriteAction) {
  const requests: unknown[] = [];
  const receipts = new Map<string, { outcome: "committed" }>();
  const invoke: UiComponentContext["invoke"] = (op, input) => {
    if (op === "graph.types") return Promise.resolve({ schema: TEST_ITEM_SCHEMA });
    if (op !== "graph.write") throw new Error("Unexpected operation " + op);
    const body = input as { readonly key: string; readonly writes: readonly { action: string }[] };
    expect(body.writes[0]?.action).toBe(action);
    requests.push(structuredClone(body));
    const receipt = receipts.get(body.key);
    if (receipt) return Promise.resolve(receipt);
    receipts.set(body.key, { outcome: "committed" });
    return Promise.reject(new Error("Response lost after commit"));
  };
  return { invoke, requests, receipts };
}

const relatedEdge = { id: "edge-1", relationType: "related", fromId: "item-1", toId: "item-2" };

function writeContext(invoke: UiComponentContext["invoke"]) {
  const ctx = makeCtx(invoke);
  const component = <P extends object>(name: string): UiComponentType<P> => {
    if (name !== "ui.relations") return ctx.component<P>(name);
    return (props: P) => {
      const p = props as {
        canUnlink: boolean;
        outgoingEdges: readonly (typeof relatedEdge)[];
        onUnlink: (edge: typeof relatedEdge) => void;
      };
      return createElement(
        "div",
        null,
        p.canUnlink && p.outgoingEdges[0]
          ? createElement(
              "button",
              {
                onClick: () => {
                  p.onUnlink(relatedEdge);
                },
              },
              "Remove",
            )
          : null,
      );
    };
  };
  const actions = ["relation.link", "relation.unlink"].map((action) => ({
    name: `item.${action}`,
    owner: "item",
    description: action,
  }));
  return { ...ctx, component, operations: [...ctx.operations, ...actions] };
}

function mountWriteAction(action: WriteAction, context: UiComponentContext, onSaved: () => void) {
  const base = makeLoaded(relatedEdge.fromId);
  const loaded = {
    ...base,
    model: { ...base.model, relations: [] },
    rawSchema: { ...TEST_ITEM_SCHEMA, relations: { out: action === "relation.link" ? ["related"] : [] } },
    outgoing: action === "relation.unlink" ? [relatedEdge] : [],
    incoming: [],
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  activeRoots.push(root);
  const render = (edges = loaded.outgoing) => {
    act(() => {
      root.render(
        action === "create"
          ? createElement(CreateRecordForm, {
              context,
              binding: loaded.binding,
              operation: "item.create",
              onCancel: () => {},
              onSaved,
            })
          : createElement(RelationsEditor, { context, loaded: { ...loaded, outgoing: edges }, onChanged: onSaved }),
      );
    });
  };
  render();
  return { host, render };
}

async function clickButton(host: HTMLElement, name: string) {
  const button = findButton(host, name);
  expect(button).toBeDefined();
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
}

for (const action of ["create", "relation.link", "relation.unlink"] as const) {
  test(`${action} recovers the receipt after commit and a lost response`, async () => {
    const server = makeLostWrite(action);
    let acknowledged = 0;
    const { host, render } = mountWriteAction(action, writeContext(server.invoke), () => acknowledged++);
    await flushMicrotasks();

    if (action === "create") {
      const input = host.querySelector("input") as HTMLInputElement;
      setInputValue(input, "New title");
      await submitForm(host.querySelector("form") as HTMLFormElement);
    } else if (action === "relation.link") {
      await clickButton(host, "Add relation");
      const input = host.querySelector("input") as HTMLInputElement;
      setInputValue(input, relatedEdge.toId);
      await clickButton(host, "Add relation");
    } else {
      await clickButton(host, "Remove");
    }

    expect(server.receipts.size).toBe(1);
    expect(acknowledged).toBe(0);
    expect(host.querySelector('[data-variant="warning"]')?.textContent ?? "").toContain("Save status is unknown");

    if (action === "relation.unlink") render([]);
    if (action === "create") {
      await submitForm(host.querySelector("form") as HTMLFormElement);
    } else {
      await clickButton(host, "Retry save");
    }

    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]).toEqual(server.requests[0]);
    expect(server.receipts.size).toBe(1);
    expect(acknowledged).toBe(1);
  });
}
