import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mermaidRenderer, type RenderInput } from "../packages/contracts/renderer/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createMermaid } from "../plugins/renderer/mermaid/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const unsafeLabel = 'Read "#lt;" <value> |\nend; %% comment :';
const participants = [
  { id: "a-b", label: unsafeLabel, href: "/entities/caller", targetRef: "role:caller" },
  { id: "a_b", label: "Service", targetRef: "software-system:service" },
];
const steps = [
  { id: "reply", order: 20, from: "a_b", to: "a-b", label: "Reply", href: "javascript:invalid" },
  { id: "request", order: 10, from: "a-b", to: "a_b", label: unsafeLabel, href: "/operation/read", title: "Read" },
];
const renamed = [
  ...steps.map((step) => ({ ...step, label: `Renamed ${step.label}` })),
  { id: "plain", order: 30, label: "Open the saved scenario" },
];
type Write = {
  value: { entity: { id: string; participants?: string; steps?: string; status?: string | null; version: number } };
};

async function verifyLegacyStatus(
  invoke: <T = unknown>(name: string, input: unknown) => Promise<T>,
  entity: Write["value"]["entity"],
) {
  assert.equal(entity.status, undefined);
  await invoke("use-case.update", {
    requestId: "set-status",
    id: entity.id,
    expectedVersion: entity.version,
    patch: { status: "active" },
  });
  const updated = await invoke<Write["value"]>("use-case.get", { id: entity.id });
  assert.equal(updated.entity.status, "active");
  assert.equal(updated.entity.steps, entity.steps);
}

void test("use-case writes accept scenarios without steps and preserve validated diagram IDs across renames", async () => {
  await withOperations(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
    ],
    async (invoke) => {
      const system = await invoke<Write>("software-system.create", { requestId: "system", name: "Example" });
      const common = {
        ownerId: system.value.entity.id,
        goal: "Read a value",
        participants: JSON.stringify(participants),
      };

      const data = {
        ...common,
        requestId: "current",
        name: "Current",
        identifier: "NEW",
        steps: JSON.stringify(steps),
      };
      await assert.rejects(invoke("use-case.create", { ...data, unexpected: true }), /Invalid input/);
      const fresh = await invoke<Write>("use-case.create", data);
      const { id } = fresh.value.entity;
      await invoke("use-case.update", { requestId: "rename", id, patch: { steps: JSON.stringify(renamed) } });
      const result = await invoke<Write["value"]>("use-case.get", { id });
      assert.equal(result.entity.steps, JSON.stringify(renamed));
      assert.equal(result.entity.participants, data.participants);
      await verifyLegacyStatus(invoke, result.entity);
      await assert.rejects(
        invoke("use-case.update", { requestId: "bad", id, patch: { steps: JSON.stringify([steps[0], steps[0]]) } }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke("use-case.upsert", { ...data, requestId: "bad-upsert", participants: "{" }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke("use-case.create", {
          ...data,
          requestId: "missing-target-ref",
          identifier: "NO-REF",
          participants: JSON.stringify([{ id: "actor", label: "Actor" }]),
        }),
        /Invalid input/,
      );
      await assert.rejects(
        invoke("use-case.update", {
          requestId: "blank-target-ref",
          id,
          patch: { participants: JSON.stringify([{ id: "actor", label: "Actor", targetRef: "   " }]) },
        }),
        /Invalid input/,
      );
    },
  );
});

async function assertFlowchartBindings(render: (input: Omit<RenderInput, "format">) => Promise<Document>) {
  const nodes = participants.map((p) => ({ ...p, kind: "service" }));
  const [, request] = steps;
  assert.ok(request);
  const label = "Read <value> & status";
  const title = "Latency < 100ms";
  const flow = await render({ nodes, edges: [{ ...request, label, title }] });
  const edge = flow.querySelector('path[data-diagram-id="request"]');
  assert.equal(edge?.getAttribute("data-diagram-href"), "/operation/read");
  assert.equal(edge.getAttribute("data-diagram-title"), title);
  assert.equal(flow.querySelector(".edgeLabel .label")?.textContent.trim(), label);
}

void test("Mermaid renders safe, stable flowchart and sequence bindings", { timeout: 20_000 }, async () => {
  const plugin = createMermaid();
  const kernel = createKernel({
    plugins: [plugin],
    grants: { mermaid: { read: [], provide: [mermaidRenderer] } },
  });
  await kernel.start();
  try {
    const render = async (input: Omit<RenderInput, "format">) => {
      const result = await kernel.use(mermaidRenderer, (api) => api.render({ format: "mermaid", ...input }));
      assert.equal(result.status, "ok", JSON.stringify(result.diagnostics));
      assert.ok(result.svg);
      assert.doesNotMatch(result.source, /\nend;/);
      if (input.edges) assert.match(result.svg, /data-diagram-title="Latency &lt; 100ms"/);
      return new DOMParser().parseFromString(result.svg, "image/svg+xml");
    };
    await assertFlowchartBindings(render);

    for (const label of [unsafeLabel, "Renamed"]) {
      const sequence = await render({ sequence: { participants, steps: steps.map((step) => ({ ...step, label })) } });
      const actor = sequence.querySelector('[data-et="participant"][data-diagram-id="a-b"]');
      assert.equal(actor?.getAttribute("data-diagram-href"), "/entities/caller");
      const arrows = [...sequence.querySelectorAll('[data-et="message"]:not(.messageText)')];
      assert.deepEqual(
        arrows.map((arrow) => arrow.getAttribute("data-diagram-id")),
        ["request", "reply"],
      );
      assert.equal(arrows[0]?.getAttribute("data-diagram-href"), "/operation/read");
      assert.equal(arrows[1]?.hasAttribute("data-diagram-href"), false);
    }
  } finally {
    await kernel.stop();
  }
});
