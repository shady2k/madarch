import { expect, test } from "bun:test";
import { NetworkError, type NetworkGateway, type NetworkRequest } from "../packages/contracts/network/src/index.ts";
import { createNetworkGateway } from "../plugins/platform/network/src/gateway.ts";
import { createInMemoryWebhookDeliveryStore } from "../plugins/interface/webhooks/src/delivery-store.ts";
import { createOutboundWebhookService } from "../plugins/interface/webhooks/src/outbound.ts";
import {
  computeBackoffMs,
  createInMemoryWebhookQueue,
  makeDeliveryIdempotencyKey,
  type WebhookSubscription,
} from "../plugins/interface/webhooks/src/outbound-types.ts";
import { verifyWebhookSignature } from "../plugins/interface/webhooks/src/signature.ts";

const NOW_MS = 1_760_000_000_000;
const SUB_ALPHA: WebhookSubscription = {
  subscriptionId: "sub-alpha",
  workspaceId: "ws-alpha",
  url: "https://hooks.example/alpha",
  secret: "out_secret_alpha",
  events: ["node.updated"],
  maxAttempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 10_000,
};
const SUB_BETA: WebhookSubscription = {
  subscriptionId: "sub-beta",
  workspaceId: "ws-beta",
  url: "https://hooks.example/beta",
  secret: "out_secret_beta",
};

function mockNetwork(responder: (req: NetworkRequest) => number | Error | Promise<number>): {
  gateway: NetworkGateway;
  requests: NetworkRequest[];
} {
  const requests: NetworkRequest[] = [];
  return {
    requests,
    gateway: {
      async request(req) {
        requests.push(req);
        const result = await responder(req);
        if (result instanceof Error) throw result;
        return {
          status: result,
          url: req.url,
          headers: {},
          body: new Uint8Array(),
          byteLength: 0,
          durationMs: 5,
          redirects: 0,
        };
      },
    },
  };
}

test("creates collision-safe idempotency keys and exponential backoff", () => {
  expect(makeDeliveryIdempotencyKey("a:b", "c")).not.toBe(makeDeliveryIdempotencyKey("a", "b:c"));
  expect(computeBackoffMs(1, 1_000, 10_000)).toBe(1_000);
  expect(computeBackoffMs(2, 1_000, 10_000)).toBe(2_000);
  expect(computeBackoffMs(3, 1_000, 10_000)).toBe(4_000);
  expect(computeBackoffMs(8, 1_000, 10_000)).toBe(10_000);
});

test("isolates subscriptions by workspace and deduplicates duplicate enqueue calls", async () => {
  const queue = createInMemoryWebhookQueue();
  const service = createOutboundWebhookService({
    network: mockNetwork(() => 200).gateway,
    queue,
    subscriptions: [SUB_ALPHA, SUB_BETA],
    now: () => NOW_MS,
  });
  const event = { eventId: "evt-1", workspaceId: "ws-alpha", eventType: "node.updated", payload: { id: "n1" } };
  const first = await service.enqueueEvent(event);
  expect(first.enqueued).toBe(1);
  expect(first.skipped).toBe(1);
  expect(queue.list()[0]?.payload.subscriptionId).toBe("sub-alpha");
  const dup = await service.enqueueEvent(event);
  expect(dup.enqueued).toBe(0);
  expect(dup.deduplicated).toBe(1);
});

function assertSigned(sent: NetworkRequest | undefined, deliveryId: string): void {
  if (!sent) throw new Error("missing sent request");
  const ctx = {
    timestampSec: Number(sent.headers?.["x-madarch-timestamp"]),
    sourceId: "madarch",
    workspaceId: "ws-alpha",
    routeKey: "sub-alpha",
    deliveryId,
    eventType: "node.updated",
  };
  expect(
    verifyWebhookSignature(SUB_ALPHA.secret, ctx, sent.body ?? "", sent.headers?.["x-madarch-signature"] ?? ""),
  ).toBe(true);
}

test("signs outbound payload and prevents concurrent/post-restart double POST", async () => {
  const store = createInMemoryWebhookDeliveryStore();
  const queue = createInMemoryWebhookQueue();
  let release: (() => void) | undefined;
  const { gateway, requests } = mockNetwork(
    () =>
      new Promise<number>((r) => {
        release = () => {
          r(204);
        };
      }),
  );
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    deliveryStore: store,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  const event = { eventId: "evt-2", workspaceId: "ws-alpha", eventType: "node.updated", payload: { ok: 1 } };
  await service.enqueueEvent(event);
  const job = queue.drain()[0]?.payload;
  if (!job) throw new Error("missing job");
  const w1 = service.deliverJob(job);
  expect((await service.deliverJob(job)).status).toBe("in_flight");
  release?.();
  expect((await w1).status).toBe("delivered");
  assertSigned(requests[0], job.idempotencyKey);
  const restarted = createOutboundWebhookService({
    network: gateway,
    queue: createInMemoryWebhookQueue(),
    deliveryStore: store,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  expect((await restarted.deliverJob(job)).status).toBe("deduplicated");
  expect((await restarted.enqueueEvent(event)).deduplicated).toBe(1);
  expect(requests).toHaveLength(1);
});

test("reclaims expired in-flight leases with fencing tokens and same delivery id", async () => {
  const store = createInMemoryWebhookDeliveryStore();
  const key = makeDeliveryIdempotencyKey("evt-lease", "sub-alpha");
  const c1 = await store.claim(key, 1, NOW_MS, 100);
  expect(c1.outcome).toBe("claimed");
  if (c1.outcome !== "claimed") return;
  const c2 = await store.claim(key, 1, NOW_MS + 100, 100);
  expect(c2.outcome).toBe("claimed");
  if (c2.outcome !== "claimed") return;
  expect(c2.reclaimed).toBe(true);
  await store.markFailed(key, c1.token, NOW_MS + 110);
  expect(await store.getStatus?.(key)).toBe("in_flight");
  await store.markDelivered(key, c2.token, NOW_MS + 120);
  expect(await store.getStatus?.(key)).toBe("delivered");
});

test("disables redirects for outbound webhooks on 307/308 across origins", async () => {
  for (const status of [307, 308]) {
    const hosts: string[] = [];
    const gw = createNetworkGateway({
      resolveHost: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
      transport: {
        send: (req) => {
          hosts.push(req.url.hostname);
          return Promise.resolve({
            status,
            headers: { location: "https://other.example/steal" },
            body: new Uint8Array(),
          });
        },
      },
    });
    const queue = createInMemoryWebhookQueue();
    const service = createOutboundWebhookService({ network: gw, queue, subscriptions: [SUB_ALPHA], now: () => NOW_MS });
    await service.enqueueEvent({
      eventId: `evt-r-${String(status)}`,
      workspaceId: "ws-alpha",
      eventType: "node.updated",
      payload: {},
    });
    const job = queue.drain()[0]?.payload;
    if (!job) throw new Error("missing job");
    const res = await service.deliverJob(job);
    expect(res.status).toBe("failed");
    expect(res.errorCode).toBe("TOO_MANY_REDIRECTS");
    expect(hosts).toEqual(["hooks.example"]);
    expect(queue.list()).toHaveLength(0);
  }
});

test("schedules exponential retries and drops stale attempts", async () => {
  const queue = createInMemoryWebhookQueue();
  const { gateway, requests } = mockNetwork(() => 503);
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  await service.enqueueEvent({ eventId: "evt-3", workspaceId: "ws-alpha", eventType: "node.updated", payload: {} });
  const job1 = queue.drain()[0]?.payload;
  if (!job1) throw new Error("missing job1");
  expect((await service.deliverJob(job1)).nextRunAt).toBe(NOW_MS + 1_000);
  expect((await service.deliverJob(job1)).status).toBe("deduplicated");
  const job2 = queue.drain()[0]?.payload;
  if (!job2) throw new Error("missing job2");
  expect((await service.deliverJob(job2)).nextRunAt).toBe(NOW_MS + 2_000);
  const job3 = queue.drain()[0]?.payload;
  if (!job3) throw new Error("missing job3");
  expect((await service.deliverJob(job3)).status).toBe("failed");
  expect(queue.list()).toHaveLength(0);
  expect(requests).toHaveLength(3);
});

test("does not retry SSRF blocks or cross-workspace tampered jobs", async () => {
  const ssrfQueue = createInMemoryWebhookQueue();
  const { gateway, requests } = mockNetwork(() => new NetworkError("SSRF_BLOCKED", "blocked"));
  const ssrfSvc = createOutboundWebhookService({
    network: gateway,
    queue: ssrfQueue,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  await ssrfSvc.enqueueEvent({ eventId: "evt-4", workspaceId: "ws-alpha", eventType: "node.updated", payload: {} });
  const ssrfJob = ssrfQueue.drain()[0]?.payload;
  if (!ssrfJob) throw new Error("missing ssrf job");
  expect((await ssrfSvc.deliverJob(ssrfJob)).errorCode).toBe("SSRF_BLOCKED");
  expect(ssrfQueue.list()).toHaveLength(0);
  expect((await ssrfSvc.deliverJob({ ...ssrfJob, workspaceId: "ws-beta" })).reason).toBe("WORKSPACE_MISMATCH");
  expect(requests).toHaveLength(1);
});
