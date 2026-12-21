import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  type OperationProvider,
  type RuleAuthority,
  type RunPrincipal,
  scopedOperations,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { automation, createAutomation } from "../plugins/platform/automation/src/index.ts";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";
import { createEvents } from "../plugins/platform/events/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { platformEvents, queue, type Queue } from "../packages/contracts/queue/src/index.ts";

const provider: ServiceToken<OperationProvider> = { name: "fixture.operations", version: "1.0.0" };
const runPrincipal: RunPrincipal = {
  runId: "run-1",
  workspaceId: "alpha",
  automationId: "audit",
  principalId: "worker",
  expiresAt: "2027-01-01T00:00:00.000Z",
  allowedOperations: ["fixture.write"],
  writeOperations: ["fixture.write"],
};
const authority: RuleAuthority = {
  ruleId: "audit",
  workspaceId: "alpha",
  principalId: "worker",
  runId: "run-1",
  runPrincipal,
};
const event = (id: string) => ({ id, workspaceId: "alpha", topic: "updated", payload: null });

function fixture(broker: Queue, enter: (workspaceId: string) => void): Plugin {
  return {
    manifest: { id: "fixture", requires: [], provides: [provider.name, queue.name] },
    setup(ctx) {
      ctx.provide(queue, broker);
      ctx.provide(provider, {
        owner: "fixture",
        prefix: "fixture",
        operations: [
          {
            name: "fixture.write",
            description: "Observe scoped execution",
            mode: "write",
            permission: "write",
            inputSchema: { parse: (input) => input },
            async handler(_input, ctx) {
              enter(ctx.workspaceId);
              await new Promise<void>((resolve) => {
                ctx.signal.addEventListener(
                  "abort",
                  () => {
                    resolve();
                  },
                  { once: true },
                );
              });
              return { outcome: "rolled_back" };
            },
          },
        ],
      });
    },
  };
}

function fixtureOperations(changed: EventTarget, allowed: () => boolean): Plugin {
  const access = (workspaceId: string, permissions: string[]) => ({
    principal: { id: "worker" },
    workspaceId,
    revision: "1",
    signal: new AbortController().signal,
    opaque: undefined,
    permissions,
  });
  return createOperations({
    onReceipt: { append: () => undefined },
    providers: [{ token: provider, owner: "fixture", prefix: "fixture" }],
    host: { current: () => access("beta", ["write"]), subscribe: () => () => {} },
    ruleHost: (binding: RuleAuthority) => ({
      current: () => access(binding.workspaceId, allowed() ? ["write"] : []),
      subscribe(listener) {
        const revoke = () => {
          listener({ workspaceId: "alpha", principalId: "worker" });
        };
        changed.addEventListener("revoke", revoke);
        return () => {
          changed.removeEventListener("revoke", revoke);
        };
      },
    }),
  });
}

const rule = {
  revision: "1",
  authority,
  permissions: ["write"],
  trigger: { topic: "updated" },
  operation: "fixture.write",
  retryLimit: 0,
};

function scenario(memory = createMemoryQueue(), definition = rule) {
  const changed = new EventTarget();
  const entered = Promise.withResolvers<undefined>();
  const seen: string[] = [];
  let allowed = false;
  const ops = fixtureOperations(changed, () => allowed);
  const kernel = createKernel({
    plugins: [
      ops,
      createEvents(),
      createAutomation([definition]),
      fixture(memory.queue, (id) => {
        seen.push(id);
        entered.resolve(undefined);
      }),
    ],
    grants: {
      fixture: { read: [], provide: [provider.name, queue.name] },
      operations: { read: [provider.name], provide: ["operations", scopedOperations.name] },
      events: { read: [queue.name], provide: [platformEvents.name] },
      automation: { read: [queue.name, platformEvents.name, scopedOperations.name], provide: [automation.name] },
    },
  });
  return {
    kernel,
    memory,
    changed,
    entered,
    seen,
    allow: (value: boolean) => {
      allowed = value;
    },
  };
}

void test("queued work cannot use ambient rights; revocation aborts the explicitly scoped running operation", async () => {
  const { kernel, memory, changed, entered, seen, allow } = scenario();
  await kernel.start();
  try {
    await kernel.use(platformEvents, (events) => events.emit(event("denied")));
    await memory.drain();
    await memory.drain();
    assert.deepEqual(seen, []);
    allow(true);
    await kernel.use(platformEvents, (events) => events.emit(event("revoked")));
    await memory.drain();
    const inFlight = memory.drain();
    await entered.promise;
    allow(false);
    changed.dispatchEvent(new Event("revoke"));
    await inFlight;
    assert.deepEqual(seen, ["alpha"]);
    const states = await kernel.use(automation, (api) => api.history("alpha").map((run) => run.status));
    assert.deepEqual(states, ["denied", "revoked"]);
  } finally {
    await kernel.stop();
  }
});

void test("pending jobs cannot adopt a replacement rule's principal, permissions or revision", async () => {
  for (const replacement of [
    {
      ...rule,
      authority: {
        ...authority,
        principalId: "new-worker",
        runPrincipal: { ...runPrincipal, principalId: "new-worker" },
      },
    },
    { ...rule, permissions: ["write", "extra"] },
    { ...rule, revision: "2" },
  ]) {
    const initial = scenario();
    await initial.kernel.start();
    try {
      await initial.kernel.use(platformEvents, (events) => events.emit(event("stale")));
      await initial.memory.drain();
    } finally {
      await initial.kernel.stop();
    }
    const next = scenario(initial.memory, replacement);
    next.allow(true);
    await next.kernel.start();
    try {
      await next.memory.drain();
      assert.deepEqual(await next.kernel.use(automation, (api) => api.history("alpha")), []);
    } finally {
      await next.kernel.stop();
    }
  }
});
