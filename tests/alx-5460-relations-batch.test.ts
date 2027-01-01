import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import RelationsView from "../plugins/ui/relations/src/browser.tsx";
import { GROUP_PAGE_SIZE, groupEdgesByType } from "../plugins/ui/relations/src/edge-card.tsx";
import { resolveRelatedLinks, resolveRelatedLinksDetailed } from "../plugins/ui/relations/src/resolve-links.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const detailOp = (prefix: string, idPrefix?: string) => ({
  name: `${prefix}.list`,
  owner: prefix,
  entityKind: prefix,
  description: `List ${prefix}`,
  collection: {
    space: "Test",
    label: prefix,
    ...(idPrefix ? { idPrefix } : {}),
    columns: ["name"],
    detail: { operation: `${prefix}.get`, inputField: "id", idField: "id", entityField: "entity" },
  },
});

const alphaDetail = defineEntityTestOperation("alpha.get", graphRow);
const nodesOp = { name: "graph.nodes", owner: "graph-operations", description: "Batch node summaries" };

function makeCtx(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  props?: UiComponentContext["props"],
): UiComponentContext {
  const lookup = createComponentLookup(
    new Map<string, { render: UiReactComponent; framework: "react" }>([
      ["ui.card", { render: CardPlugin, framework: "react" }],
      ["ui.badge", { render: BadgePlugin, framework: "react" }],
      ["ui.button", { render: ButtonPlugin as UiReactComponent, framework: "react" }],
    ]),
  );
  return {
    instanceId: "rel-test",
    componentId: "ui.relations",
    operations,
    invoke,
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    ...(props ? { props } : {}),
  };
}

void test("resolveRelatedLinks uses single graph.nodes batch request instead of N+1 *.get", async () => {
  const ops = [nodesOp, detailOp("file", "file-"), detailOp("person", "person-")];
  const calls: string[] = [];
  const ctx = makeCtx(ops, (op, input) => {
    calls.push(op);
    assert.equal(op, "graph.nodes");
    const ids = (input as { ids: string[] }).ids;
    return Promise.resolve(
      Object.fromEntries(
        ids.map((id) => [id, { id, entityType: id.startsWith("file-") ? "file" : "person", title: `Title ${id}` }]),
      ),
    );
  });
  const ids = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? `file-${String(i)}` : `person-${String(i)}`));
  const links = await resolveRelatedLinks(ctx, ids, ctx.signal, { batchOperation: "graph.nodes" });
  assert.deepEqual(calls, ["graph.nodes"]);
  assert.equal(links.size, 50);
  assert.equal(links.get("file-0")?.title, "Title file-0");
  assert.equal(links.get("person-1")?.owner, "person");
});

void test("resolveRelatedLinks fallback stops immediately on network error without cascading to other *.get", async () => {
  const ops = Array.from({ length: 20 }, (_, i) => detailOp(`kind${String(i)}`));
  const calls: string[] = [];
  const ctx = makeCtx(ops, (op) => {
    calls.push(op);
    return Promise.reject(new TypeError("Failed to fetch"));
  });
  const links = await resolveRelatedLinks(ctx, ["unknown-1"]);
  assert.equal(links.size, 0);
  assert.equal(calls.length, 1);
});

void test("resolveRelatedLinks fallback retries next op only on explicit 404", async () => {
  const ops = [detailOp("alpha", "a-"), detailOp("beta", "b-")];
  const calls: string[] = [];
  const ctx = makeCtx(ops, (op, input) => {
    calls.push(op);
    const id = (input as { id?: string }).id ?? "";
    if (op === alphaDetail.name) return Promise.reject(Object.assign(new Error("Not found"), { status: 404 }));
    return Promise.resolve({ entity: { id, name: `Beta ${id}` } });
  });
  const links = await resolveRelatedLinks(ctx, ["a-1"]);
  assert.deepEqual(calls, ["alpha.get", "beta.get"]);
  assert.equal(links.get("a-1")?.title, "Beta a-1");
});

void test("resolveRelatedLinks fallback caps concurrency to at most 4 in-flight requests", async () => {
  const ops = [detailOp("item", "item-")];
  let active = 0;
  let peak = 0;
  const ctx = makeCtx(ops, async (_op, input) => {
    active += 1;
    if (active > peak) peak = active;
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    const id = (input as { id?: string }).id ?? "";
    return { entity: { id, name: `Name ${id}` } };
  });
  const ids = Array.from({ length: 16 }, (_, i) => `item-${String(i)}`);
  const links = await resolveRelatedLinks(ctx, ids);
  assert.equal(links.size, 16);
  assert.ok(peak <= 4, `expected peak concurrency <= 4, got ${String(peak)}`);
});

void test("groupEdgesByType groups edges preserving insertion order", () => {
  const groups = groupEdgesByType([
    { id: "1", relationType: "contains", targetId: "f1" },
    { id: "2", relationType: "authoredBy", targetId: "p1" },
    { id: "3", relationType: "contains", targetId: "f2" },
  ]);
  assert.deepEqual(
    groups.map((g) => [g.relationType, g.edges.map((e) => e.id)]),
    [
      ["contains", ["1", "3"]],
      ["authoredBy", ["2"]],
    ],
  );
});

const outgoingFixture = () =>
  Array.from({ length: 45 }, (_, i) => ({
    id: `e-${String(i)}`,
    relationType: "contains",
    targetId: `file-${String(i)}`,
  }));

async function mountRelations(ctx: UiComponentContext): Promise<HTMLElement> {
  let host: HTMLElement | undefined;
  await SharedReact.act(async () => {
    host = mountReactComponent(RelationsView, ctx);
    await Promise.resolve();
  });
  assert.ok(host);
  return host;
}

async function expand(button: HTMLButtonElement): Promise<void> {
  await SharedReact.act(async () => {
    button.click();
    await Promise.resolve();
  });
}

void test("ui.relations paginates groups and only resolves visible edge targets until Show more", async () => {
  const requestedIds: string[][] = [];
  const ops = [nodesOp, detailOp("file", "file-")];
  const outgoingEdges = outgoingFixture();
  const ctx = makeCtx(
    ops,
    (op, input) => {
      assert.equal(op, "graph.nodes");
      const ids = (input as { ids: string[] }).ids;
      requestedIds.push(ids);
      return Promise.resolve(
        Object.fromEntries(ids.map((id) => [id, { id, entityType: "file", title: `File ${id}` }])),
      );
    },
    { outgoingEdges, incomingEdges: [], bindings: { operations: { nodes: "graph.nodes" } } },
  );
  const host = await mountRelations(ctx);
  assert.equal(requestedIds.length, 1);
  assert.equal(requestedIds[0]?.length, GROUP_PAGE_SIZE);
  assert.equal(host.querySelectorAll("li").length, GROUP_PAGE_SIZE);

  const showMore = host.querySelector<HTMLButtonElement>("button");
  assert.ok(showMore);
  assert.match(showMore.textContent, /20 \/ 25/);

  await expand(showMore);
  assert.equal(requestedIds.length, 2);
  assert.equal(requestedIds[1]?.length, GROUP_PAGE_SIZE);
  assert.equal(host.querySelectorAll("li").length, GROUP_PAGE_SIZE * 2);
  assert.equal(host.querySelectorAll("a").length, GROUP_PAGE_SIZE * 2);
});

void test("resolveRelatedLinksDetailed keeps failed batch ids unsettled so they can be retried", async () => {
  const ops = [nodesOp, detailOp("file", "file-")];
  let fail = true;
  const ctx = makeCtx(ops, (op, input) => {
    assert.equal(op, "graph.nodes");
    if (fail) return Promise.reject(new TypeError("Failed to fetch"));
    const ids = (input as { ids: string[] }).ids;
    return Promise.resolve(Object.fromEntries(ids.map((id) => [id, { id, entityType: "file", title: `File ${id}` }])));
  });
  const first = await resolveRelatedLinksDetailed(ctx, ["file-1", "file-2"], ctx.signal, {
    batchOperation: "graph.nodes",
  });
  assert.equal(first.links.size, 0);
  assert.equal(first.settled.size, 0);
  fail = false;
  const second = await resolveRelatedLinksDetailed(ctx, ["file-1", "file-2"], ctx.signal, {
    batchOperation: "graph.nodes",
  });
  assert.equal(second.links.size, 2);
  assert.deepEqual([...second.settled].sort(), ["file-1", "file-2"]);
});

void test("ui.relations retries previously failed ids when Show more expands the group", async () => {
  const requestedIds: string[][] = [];
  let fail = true;
  const ops = [nodesOp, detailOp("file", "file-")];
  const outgoingEdges = outgoingFixture();
  const ctx = makeCtx(
    ops,
    (op, input) => {
      assert.equal(op, "graph.nodes");
      const ids = (input as { ids: string[] }).ids;
      requestedIds.push(ids);
      if (fail) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve(
        Object.fromEntries(ids.map((id) => [id, { id, entityType: "file", title: `File ${id}` }])),
      );
    },
    {
      outgoingEdges,
      incomingEdges: [],
      bindings: { operations: { nodes: "graph.nodes" } },
    },
  );
  const host = await mountRelations(ctx);
  assert.equal(requestedIds.length, 1);
  assert.equal(host.querySelectorAll("a").length, 0);

  fail = false;
  const showMore = host.querySelector<HTMLButtonElement>("button");
  assert.ok(showMore);
  await expand(showMore);
  assert.equal(requestedIds.length, 2);
  const retried = requestedIds[1] ?? [];
  assert.equal(retried.length, 40);
  assert.ok(retried.includes("file-0"));
  assert.ok(retried.includes("file-39"));
  assert.equal(host.querySelectorAll("a").length, 40);
});

void test("ui.relations keeps the first batch when Show more is clicked before it resolves", async () => {
  const requestedIds: string[][] = [];
  const resolvers: (() => void)[] = [];
  const ops = [nodesOp, detailOp("file", "file-")];
  const outgoingEdges = outgoingFixture();
  const ctx = makeCtx(
    ops,
    (op, input) => {
      assert.equal(op, "graph.nodes");
      const ids = (input as { ids: string[] }).ids;
      requestedIds.push(ids);
      return new Promise((resolve) => {
        resolvers.push(() => {
          resolve(Object.fromEntries(ids.map((id) => [id, { id, entityType: "file", title: `File ${id}` }])));
        });
      });
    },
    {
      outgoingEdges,
      incomingEdges: [],
      bindings: { operations: { nodes: "graph.nodes" } },
    },
  );
  const host = await mountRelations(ctx);
  assert.equal(requestedIds.length, 1);
  const showMore = host.querySelector<HTMLButtonElement>("button");
  assert.ok(showMore);
  await expand(showMore);
  assert.equal(requestedIds.length, 2);
  assert.equal(requestedIds[1]?.length, 20);
  await SharedReact.act(async () => {
    for (const resolve of resolvers) resolve();
    await Promise.resolve();
  });
  assert.equal(host.querySelectorAll("li").length, 40);
  assert.equal(host.querySelectorAll("a").length, 40);
});

void test("a known href still gets its missing title and can retry on the last page", async () => {
  let calls = 0;
  const href = "/known/file-0";
  const ctx = makeCtx(
    [nodesOp, detailOp("file", "file-")],
    () => {
      if (++calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({ "file-0": { id: "file-0", entityType: "file", title: "src/index.ts" } });
    },
    {
      outgoingEdges: [{ id: "e-0", relationType: "contains", targetId: "file-0", targetHref: href }],
      bindings: { operations: { nodes: "graph.nodes" } },
    },
  );
  const host = await mountRelations(ctx);
  const retry = host.querySelector<HTMLButtonElement>("button");
  assert.ok(retry);
  await expand(retry);
  const link = host.querySelector("a");
  assert.ok(link);
  assert.equal(link.getAttribute("href"), href);
  assert.equal(link.textContent, "src/index.ts");
  assert.equal(host.querySelector("button"), null);
});
