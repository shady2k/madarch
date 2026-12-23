import assert from "node:assert/strict";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityBlock, entityBlock } from "../plugins/entity/block/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

export interface EdgeView {
  readonly id: string;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly version?: number;
  readonly position?: string;
}
export interface EntityView {
  readonly entity: Record<string, unknown> & { readonly id: string; readonly version: number };
  readonly outgoing: readonly EdgeView[];
  readonly incoming: readonly EdgeView[];
}
export interface ApplyResult {
  readonly outcome: string;
  readonly conflict?: string;
  readonly value?: { readonly entity: EdgeView; readonly unchanged?: true };
}

const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  revision: c.revision,
  subject: c.principal.id,
});
const PEERS = [
  ["service", entityService, createEntityService],
  ["component", entityComponent, createEntityComponent],
  ["statement", entityStatement, createEntityStatement],
] as const;

export const stmtPayload = (name: string, text: string) => ({
  page: "kernel",
  name,
  section: null,
  order: 1,
  text,
  language: "en",
  author: "tester",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
  staleReason: null,
});

function buildKernel(withPeers: boolean) {
  const specs = [["block", entityBlock, createEntityBlock], ...(withPeers ? PEERS : [])] as const;
  const providers = specs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost(
    "tester",
    "block-ws",
    specs.flatMap(([p]) => [`${p}.read`, `${p}.write`]),
  );
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...specs.map(([, , c]) => c({ resolveScope })),
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage.name] },
      "system.graph": { read: [graphStorage.name], provide: [graph.name] },
      operations: { read: providers.map((p) => p.token.name), provide: [operations.name] },
      ...Object.fromEntries(
        providers.map((p) => [`system.entity.${p.prefix}`, { read: [graph.name], provide: [p.token.name] }]),
      ),
    },
  });
}

export async function bootBlockEnv(withPeers = false) {
  const kernel = buildKernel(withPeers);
  await kernel.start();
  let seq = 0;
  const req = () => `req-${String(++seq)}`;
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  const create = async (prefix: string, fields: object) => {
    const res = await call<{ outcome: string; value: { entity: { id: string } } }>(`${prefix}.create`, {
      requestId: req(),
      ...fields,
    });
    assert.equal(res.outcome, "committed");
    return res.value.entity.id;
  };
  const link = (relationType: string, fromId: string, toId: string, extra: object = {}) =>
    call<ApplyResult>("block.relation.link", { requestId: req(), relationType, fromId, toId, ...extra });
  const move = (relationType: string, fromId: string, toId: string, expectedVersion: number, placement: object) =>
    call<ApplyResult>("block.relation.move", {
      requestId: req(),
      relationType,
      fromId,
      toId,
      expectedVersion,
      placement,
    });
  const readPos = async (edgeId: string) => {
    const page = await kernel.use(graph, (g) =>
      g.read(
        { graphId: "block-ws", revision: "r1", subject: "tester" },
        { ids: [`edge:${edgeId}`] },
        new AbortController().signal,
      ),
    );
    const pos = (page.items[0] as { value: EdgeView } | undefined)?.value.position;
    assert.equal(typeof pos, "string");
    return pos as string;
  };
  return { req, call, create, link, move, readPos, stop: () => kernel.stop() };
}

type BlockEnv = Awaited<ReturnType<typeof bootBlockEnv>>;

export const triples = (edges: readonly EdgeView[]) => edges.map((e) => [e.relationType, e.fromId, e.toId]);

export function committedId(res: ApplyResult): string {
  assert.equal(res.outcome, "committed");
  assert.equal(res.value?.entity.position, undefined);
  assert.ok(res.value?.entity.id);
  return res.value.entity.id;
}

export async function seedPeers(env: BlockEnv) {
  const svcId = await env.create("service", { name: "madarch" });
  const compId = await env.create("component", {
    name: "kernel",
    title: "Kernel",
    componentKind: "kernel",
    ownerId: svcId,
  });
  const blockA = await env.create("block", { name: "a", title: "Block A" });
  const blockB = await env.create("block", { name: "b", title: "Block B" });
  return { svcId, compId, blockA, blockB };
}
