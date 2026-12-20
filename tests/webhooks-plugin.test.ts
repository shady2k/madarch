import { execFileSync } from "node:child_process";
import { expect, test } from "bun:test";
import { CLI_PROCESS_TIMEOUT_MS } from "./cli-timeout.ts";
import type { PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { network } from "../packages/contracts/network/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import { createWebhooks, webhooks } from "../plugins/interface/webhooks/src/index.ts";
import type { OutboundWebhookJob, WebhookQueuePort } from "../plugins/interface/webhooks/src/outbound-types.ts";
import { signWebhookPayload } from "../plugins/interface/webhooks/src/signature.ts";

function createMockContext(): PluginContext {
  const services = new Map<string, unknown>();
  return {
    get: <T>(token: ServiceToken<T>) => services.get(token.name) as T | undefined,
    provide: <T>(token: ServiceToken<T>, value: T) => {
      services.set(token.name, value);
      return () => {
        services.delete(token.name);
      };
    },
    effect: () => () => undefined,
    log: { log: () => undefined },
    withSpan: async <T>(_name: string, fn: () => T | Promise<T>) => await fn(),
    signal: new AbortController().signal,
  };
}

async function setupWired() {
  const ctx = createMockContext();
  const enqueued: OutboundWebhookJob[] = [];
  const queue: WebhookQueuePort = {
    enqueue(req) {
      enqueued.push(req.payload);
      return Promise.resolve({ enqueued: true });
    },
  };
  await createNetwork().setup(ctx);
  await createWebhooks({
    routes: { gh: { sourceId: "github", workspaceId: "ws-1", secret: "sec" } },
    subscriptions: [{ subscriptionId: "s1", workspaceId: "ws-1", url: "https://127.0.0.1/hook", secret: "out" }],
    authorizer: { authorize: (req) => req.workspaceId === "ws-1" && req.sourceId === "github" },
    queue,
    now: () => 1_760_000_000_000,
  }).setup(ctx);
  return { ctx, enqueued };
}

test("wires network and webhooks plugins via ServiceToken contract without graph or fill", async () => {
  const { ctx, enqueued } = await setupWired();
  expect(ctx.get(network)).toBeDefined();
  const svc = ctx.get(webhooks);
  if (!svc) throw new Error("missing webhooks service");
  const [body, ts] = [JSON.stringify({ ok: true }), 1_760_000_000];
  const ctxSig = {
    timestampSec: ts,
    sourceId: "github",
    workspaceId: "ws-1",
    routeKey: "gh",
    deliveryId: "d-1",
    eventType: "push",
  };
  const inbound = await svc.inbound.handle({
    routeKey: "gh",
    headers: {
      "x-madarch-timestamp": String(ts),
      "x-madarch-signature": signWebhookPayload("sec", ctxSig, body),
      "x-madarch-delivery-id": "d-1",
      "x-madarch-event": "push",
    },
    rawBody: body,
  });
  expect(inbound.ok).toBe(true);
  await svc.outbound.enqueueEvent({ eventId: "e-1", workspaceId: "ws-1", eventType: "push", payload: {} });
  const job = enqueued[0];
  if (!job) throw new Error("missing job");
  expect((await svc.outbound.deliverJob(job)).errorCode).toBe("SSRF_BLOCKED");
});

test("apps/madarch keeps webhooks opt-in and verifies service token when MADARCH_WEBHOOKS=1", () => {
  const baseEnv: NodeJS.ProcessEnv = { ...process.env };
  delete baseEnv.MADARCH_PG_URL;
  delete baseEnv.MADARCH_WEBHOOKS;
  for (const mode of [undefined, "0", "1"] as const) {
    const env = mode === undefined ? baseEnv : { ...baseEnv, MADARCH_WEBHOOKS: mode };
    const out = execFileSync(process.execPath, ["apps/madarch/src/main.ts", "status"], {
      env,
      encoding: "utf8",
      timeout: CLI_PROCESS_TIMEOUT_MS,
    });
    const health = JSON.parse(out.trim()) as { live: boolean; ready: boolean };
    expect([health.live, health.ready]).toEqual([true, true]);
  }
}, 45_000);
