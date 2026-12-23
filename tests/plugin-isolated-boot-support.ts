import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Disposable, Plugin, PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";

type Kernel = ReturnType<typeof createKernel>;
type Grants = NonNullable<NonNullable<Parameters<typeof createKernel>[0]>["grants"]>;
type CapabilityRef = Plugin["manifest"]["requires"][number];

const noop = (): undefined => undefined;
const okTx = () => Promise.resolve({ outcome: "committed", value: undefined });
const PENDING_ONLY_REQUIRES = new Set(["pg-boss"]);
const ACTIVE_DISPOSED = ["loading", "active", "unloading", "disposed"] as const;
const CYCLED = ["loading", "active", "unloading", "pending", "loading", "active", "unloading", "disposed"] as const;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tokenName = (ref: CapabilityRef): string => (typeof ref === "string" ? ref : ref.name);
const toToken = (ref: CapabilityRef): ServiceToken<unknown> =>
  typeof ref === "string" ? { name: ref, version: "1.0.0" } : ref;
const formatMissing = (refs: readonly CapabilityRef[]): string[] =>
  refs.map((ref) => (typeof ref === "string" ? `${ref}@1.0.0` : `${ref.name}@${ref.version}`));
export const snapOf = (kernel: Kernel, id: string) => kernel.plugins().find((item) => item.id === id);
export const statesOf = (kernel: Kernel, id: string): unknown[] =>
  kernel.observability
    .records()
    .flatMap(({ message, fields }) => (message === "plugin.status" && fields.plugin === id ? [fields.state] : []));
const okSnap = (id: string, state: string) => ({ id, state, missingRequires: undefined, errors: undefined });

function reqStub(name: string): unknown {
  if (name === "network") return { serve: () => ({ port: 0, close: () => Promise.resolve() }), register: () => noop };
  if (name === "queue")
    return { register: () => noop, enqueue: () => Promise.resolve("id"), subscribe: () => noop, consume: () => noop };
  if (name === "operations.registry") return { register: () => noop };
  if (name === "graph.storage") return { transaction: okTx };
  if (name === "workspace.state") {
    const state = { lastWorkspaceId: null, workspaces: [] };
    return { read: () => state, transact: (_file: string, change: (s: typeof state) => unknown) => change(state) };
  }
  if (name === "marketplace.files")
    return {
      readSources: () => [],
      writeSources: () => undefined,
      readPackages: () => [],
      readLocalIndex: () => ({ templates: [], plugins: [] }),
    };
  if (name === "storage")
    return {
      transaction: okTx,
      query: () => Promise.resolve({ rows: [] }),
      migrate: () => Promise.resolve(),
      outbox: { initialize: () => Promise.resolve() },
      eventLog: { append: () => Promise.resolve(), list: () => Promise.resolve({ items: [] }) },
    };
  return { register: () => noop, subscribe: () => noop, invoke: () => Promise.resolve({}) };
}

async function waitPluginActive(kernel: Kernel, id: string, timeoutMs = 2000): Promise<void> {
  if (snapOf(kernel, id)?.state === "active") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let off: Disposable | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      off = kernel.observability.logs.subscribe(({ message, fields }) => {
        if (message !== "plugin.status" || fields.plugin !== id || fields.state !== "active") return;
        resolve();
      });
      if (snapOf(kernel, id)?.state === "active") resolve();
      timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${id} to become active`));
      }, timeoutMs);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (off) await off();
  }
}

export async function checkReject(plugin: Plugin, grants: Grants, message: RegExp, label: string): Promise<void> {
  const kernel = createKernel({ plugins: [plugin], grants });
  try {
    await assert.rejects(() => kernel.start(), { name: "Error", message }, label);
  } finally {
    await kernel.stop();
  }
}

export async function assertActiveDisposed(kernel: Kernel, id: string, label: string): Promise<void> {
  try {
    await kernel.start();
    assert.deepEqual(snapOf(kernel, id), okSnap(id, "active"), label);
    assert.equal(kernel.health().ready, true, `${label} (${id}) health.ready`);
  } finally {
    await kernel.stop();
  }
  assert.deepEqual(snapOf(kernel, id), okSnap(id, "disposed"), label);
  assert.deepEqual(statesOf(kernel, id), [...ACTIVE_DISPOSED], `${label} (${id}) states`);
}

async function assertPendingDisposed(rel: string, plugin: Plugin, grant: Grants[string]): Promise<void> {
  const { id, requires } = plugin.manifest;
  const kernel = createKernel({ plugins: [plugin], grants: { [id]: grant } });
  try {
    await kernel.start();
    assert.deepEqual(snapOf(kernel, id), { ...okSnap(id, "pending"), missingRequires: formatMissing(requires) }, rel);
    assert.equal(kernel.health().ready, false, `${rel} (${id}) pending health.ready`);
  } finally {
    await kernel.stop();
  }
  assert.deepEqual(snapOf(kernel, id), okSnap(id, "disposed"), rel);
  assert.deepEqual(statesOf(kernel, id), ["unloading", "disposed"], `${rel} (${id}) pending->disposed`);
}

export async function assertRevokeRestore(
  kernel: Kernel,
  id: string,
  firstReq: CapabilityRef,
  withdrawFirst: () => ReturnType<Disposable> | undefined,
  publishFirst: () => Disposable | undefined,
  label: string,
  timeoutMs = 2000,
): Promise<void> {
  try {
    await kernel.start();
    assert.deepEqual(snapOf(kernel, id), okSnap(id, "active"), label);
    assert.equal(kernel.health().ready, true, `${label} (${id}) ready`);
    const removal = withdrawFirst();
    assert.ok(removal instanceof Promise, `${label} (${id}) expected async dependency withdrawal`);
    assert.equal(snapOf(kernel, id)?.state, "unloading", `${label} (${id}) unloading on withdraw`);
    await removal;
    assert.deepEqual(
      snapOf(kernel, id),
      { ...okSnap(id, "pending"), missingRequires: formatMissing([firstReq]) },
      label,
    );
    const active = waitPluginActive(kernel, id, timeoutMs);
    assert.ok(publishFirst(), `${label} (${id}) expected republish disposable`);
    assert.equal(snapOf(kernel, id)?.state, "loading", `${label} (${id}) loading on republish`);
    await active;
    assert.deepEqual(snapOf(kernel, id), okSnap(id, "active"), label);
  } finally {
    await kernel.stop();
  }
  assert.deepEqual(snapOf(kernel, id), okSnap(id, "disposed"), label);
  assert.deepEqual(statesOf(kernel, id), [...CYCLED], `${label} (${id}) full cycle`);
}

async function assertStubCycle(rel: string, plugin: Plugin, grant: Grants[string]): Promise<void> {
  const { id, requires } = plugin.manifest;
  const firstReq = requires[0];
  assert.ok(firstReq !== undefined);
  let providerCtx: PluginContext | undefined;
  let firstDrop: Disposable | undefined;
  const stubPlugin: Plugin = {
    manifest: { id: "iso-stub", requires: [], provides: requires },
    setup(ctx) {
      providerCtx = ctx;
      requires.forEach((req, idx) => {
        const drop = ctx.provide(toToken(req), reqStub(tokenName(req)));
        if (idx === 0) firstDrop = drop;
      });
    },
  };
  const kernel = createKernel({
    plugins: [stubPlugin, plugin],
    grants: { "iso-stub": { provide: requires }, [id]: grant },
  });
  await assertRevokeRestore(
    kernel,
    id,
    firstReq,
    () => firstDrop?.(),
    () => {
      firstDrop = providerCtx?.provide(toToken(firstReq), reqStub(tokenName(firstReq)));
      return firstDrop;
    },
    rel,
  );
}

export async function assertSelfBoot(
  rel: string,
  plugin: Plugin,
): Promise<"active-disposed" | "pending-and-cycled" | "pg-deferred-requires"> {
  const { id, requires, optional = [], provides } = plugin.manifest;
  await checkReject(plugin, {}, new RegExp(`^Unauthorized plugin: ${escapeRe(id)}$`), rel);
  const grant = {
    read: [...requires, ...optional],
    provide: provides,
    ...(id === "telemetry" ? { observeLogs: true } : {}),
  };
  if (requires.length === 0) {
    const kernel = createKernel({ plugins: [plugin], grants: { [id]: grant } });
    await assertActiveDisposed(kernel, id, rel);
    return "active-disposed";
  }
  await checkReject(plugin, { [id]: { read: [], provide: provides } }, /^Unauthorized read service: /, rel);
  await assertPendingDisposed(rel, plugin, grant);
  if (PENDING_ONLY_REQUIRES.has(id)) return "pg-deferred-requires";
  await assertStubCycle(rel, plugin, grant);
  return "pending-and-cycled";
}
