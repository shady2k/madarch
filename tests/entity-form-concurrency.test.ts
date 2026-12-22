import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiInputProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { ObjectEditForm } from "../plugins/view/object-page/src/edit-form.tsx";
import { parseEditSchema } from "../plugins/view/object-page/src/schema-edit.ts";
import { act, click, fill } from "./entity-form-http-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import type { ApplyOutcome } from "../packages/contracts/graph/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

type Fixture = readonly [
  ServiceToken<OperationProvider>,
  (o: { resolveScope: typeof resolveScope }) => Plugin,
  string,
  Record<string, unknown>,
];
type Invoke = <T = unknown>(name: string, input: unknown) => Promise<T>;
const fixtures = {
  task: [entityTask, createEntityTask, "title", {}],
  adr: [entityAdr, createEntityAdr, "title", { context: "Context", decision: "Decision" }],
  component: [entityComponent, createEntityComponent, "title", { componentKind: "plugin" }],
  diagram: [entityDiagram, createEntityDiagram, "title", { format: "mermaid", content: "graph TD;A" }],
  requirement: [entityRequirement, createEntityRequirement, "type", { identifier: "REQ-1", statement: "Requirement" }],
  milestone: [entityMilestone, createEntityMilestone, "name", { identifier: "M-1" }],
} satisfies Record<string, Fixture>;
type Prefix = keyof typeof fixtures;

async function create(invoke: Invoke, prefix: string, fields: Record<string, unknown>) {
  const receipt = await invoke<ApplyOutcome>(`${prefix}.create`, { requestId: `seed:${prefix}`, ...fields });
  assert.equal(receipt.outcome, "committed");
  const entity = receipt.value?.entity as Record<string, unknown> | undefined;
  assert.ok(entity && typeof entity.id === "string");
  return { ...entity, id: entity.id };
}

function withVersionedEntity(
  prefix: Prefix,
  run: (invoke: Invoke, entity: Awaited<ReturnType<typeof create>>, field: string) => Promise<void>,
) {
  const [token, plugin, field, fields] = fixtures[prefix];
  return withOperations(
    [
      [prefix, token, plugin({ resolveScope })],
      ["service", entityService, createEntityService({ resolveScope })],
    ],
    async (invoke) => {
      const owner =
        prefix === "component" ? { ownerId: (await create(invoke, "service", { name: "example" })).id } : {};
      const entity = await create(invoke, prefix, { ...fields, ...owner, [field]: "Original" });
      await run(invoke, entity, field);
    },
  );
}

const h = SharedReact.createElement;
function Input({ props }: UiReactComponentProps<UiInputProps>) {
  const { onChange, ...attributes } = props ?? {};
  return h("input", { ...attributes, onInput: onChange });
}
const widgets = {
  "ui.alert": Alert,
  "ui.button": Button,
  "ui.card": Card,
  "ui.form": Form,
  "ui.field-label": Form,
  "ui.input": Input,
};
const operationsFor = (prefix: string, field: string): UiComponentContext["operations"] => [
  {
    name: `${prefix}.list`,
    owner: prefix,
    description: "",
    collection: {
      space: "Entities",
      label: "Entities",
      columns: [field],
      detail: { operation: `${prefix}.get`, idField: "id", inputField: "id", entityField: "entity" },
    },
  },
];
function mountEdit(
  invoke: UiComponentContext["invoke"],
  onSaved: () => void,
  prefix: string,
  id: string,
  entity: Readonly<Record<string, unknown>>,
  field = "title",
) {
  const context: UiComponentContext = {
    instanceId: "concurrent-edit",
    componentId: "test",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(widgets).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations: operationsFor(prefix, field),
    invoke,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return mountReactComponent(
    ({ context: ctx }) =>
      h(ObjectEditForm, {
        context: ctx,
        prefix,
        id,
        entity,
        metadata: { label: prefix, space: "Test", columns: [field] },
        onSaved,
        onCancel: () => {},
        schema: parseEditSchema({ fields: [field] }),
      }),
    context,
  );
}

const submit = (host: HTMLElement) =>
  act(() => {
    click(host);
  });

async function openDraft(host: HTMLElement) {
  await act(() => {
    document.body.append(host);
  });
  await act(() => {
    fill(host, "input", "Draft");
  });
}

function unavailableOnce(invoke: Invoke) {
  const calls: [string, unknown][] = [];
  const results: unknown[] = [];
  const transport: UiComponentContext["invoke"] = async (name, input) => {
    calls.push([name, input]);
    if (calls.length === 1) throw Object.assign(new Error("Service unavailable"), { status: 503 });
    const receipt = await invoke(name, input);
    results.push(receipt);
    return receipt;
  };
  return { calls, results, transport };
}

async function retryAcrossEdit(
  prefix: string,
  id: string,
  field: string,
  original: Readonly<Record<string, unknown>>,
  invoke: Invoke,
) {
  const { calls, results, transport } = unavailableOnce(invoke);
  const onSaved = test.mock.fn();
  const host = mountEdit(transport, onSaved, prefix, id, original, field);
  try {
    await openDraft(host);
    await submit(host);
    assert.match(host.textContent, /write outcome is unknown/i);
    await submit(host);
    assert.match(host.textContent, /try saving again/i);
    await invoke(`${prefix}.update`, { requestId: "other", id, patch: { [field]: "Other" } });
    await submit(host);
    const { entity } = await invoke<{ entity: Record<string, unknown> }>(`${prefix}.get`, { id });
    assert.equal(entity[field], "Other");
    assert.equal(entity.version, 2);
    assert.equal(host.querySelector("input")?.value, "Draft");
    assert.match(host.textContent, /record changed/i);
    assert.equal(onSaved.mock.callCount(), 0);
    assert.deepEqual(results[1], { outcome: "rolled_back", conflict: "version" });
    assert.deepEqual(calls[2], calls[0]);
    assert.deepEqual(calls[1], [`${prefix}.get`, { id }]);
  } finally {
    host.remove();
  }
}

for (const prefix of ["task", "adr", "component", "diagram", "requirement", "milestone"] as const) {
  void test(`retry after a 503 and a read of v1 preserves a concurrent ${prefix} edit`, () =>
    withVersionedEntity(prefix, (invoke, original, field) =>
      retryAcrossEdit(prefix, original.id, field, original, invoke),
    ));
}

for (const prefix of ["task", "adr", "component", "diagram", "requirement", "milestone", "custom-entity"]) {
  void test(`${prefix} form refuses a write without a valid original version`, async () => {
    for (const version of [undefined, "1", 0, 1.5, null, Number.MAX_SAFE_INTEGER + 1]) {
      const onSaved = test.mock.fn();
      const invoke = test.mock.fn(() => Promise.resolve({ outcome: "committed" }));
      const entity = { title: "Original", version };
      const host = mountEdit(invoke, onSaved, prefix, "example", entity);
      try {
        await openDraft(host);
        await submit(host);
        assert.equal(invoke.mock.callCount(), 0);
        assert.equal(onSaved.mock.callCount(), 0);
        assert.equal(host.querySelector("input")?.value, "Draft");
        assert.match(host.textContent, /record changed/i);
      } finally {
        host.remove();
      }
    }
  });
}
