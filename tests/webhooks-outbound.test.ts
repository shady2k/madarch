import { expect, test } from "bun:test";
import { NetworkError, type NetworkGateway, type NetworkRequest } from "../packages/contracts/network/src/index.ts";
import {
  computeBackoffMs,
  createInMemoryWebhookQueue,
  createOutboundWebhookService,
  makeDeliveryIdempotencyKey,
  verifyWebhookSignature,
  type WebhookSubscription,
} from "../plugins/interface/webhooks/src/index.ts";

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

function mockNetwork(responder: (req: NetworkRequest) => number | Error): {
  gateway: NetworkGateway;
  requests: NetworkRequest[];
} {
  const requests: NetworkRequest[] = [];
  return {
    requests,
    gateway: {
      request(req) {
        requests.push(req);
        const result = responder(req);
        if (result instanceof Error) return Promise.reject(result);
        return Promise.resolve({
          status: result,
          url: req.url,
          headers: {},
          body: new Uint8Array(),
          byteLength: 0,
          durationMs: 5,
          redirects: 0,
        });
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
  const { gateway } = mockNetwork(() => 200);
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    subscriptions: [SUB_ALPHA, SUB_BETA],
    now: () => NOW_MS,
  });
  const first = await service.enqueueEvent({
    eventId: "evt-1",
    workspaceId: "ws-alpha",
    eventType: "node.updated",
    payload: { id: "n1" },
  });
  expect(first.enqueued).toBe(1);
  expect(first.skipped).toBe(1);
  expect(queue.list()[0]?.payload.subscriptionId).toBe("sub-alpha");

  const duplicate = await service.enqueueEvent({
    eventId: "evt-1",
    workspaceId: "ws-alpha",
    eventType: "node.updated",
    payload: { id: "n1" },
  });
  expect(duplicate.enqueued).toBe(0);
  expect(duplicate.deduplicated).toBe(1);
});

test("signs outbound payload, delivers once, and deduplicates repeated job execution", async () => {
  const queue = createInMemoryWebhookQueue();
  const { gateway, requests } = mockNetwork(() => 204);
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  await service.enqueueEvent({
    eventId: "evt-2",
    workspaceId: "ws-alpha",
    eventType: "node.updated",
    payload: { title: "Doc" },
  });
  const job = queue.drain()[0]?.payload;
  expect(job).toBeDefined();
  if (!job) return;

  expect((await service.deliverJob(job)).status).toBe("delivered");
  const sent = requests[0];
  if (!sent) throw new Error("missing sent request");
  const ts = Number(sent.headers?.["x-madarch-timestamp"]);
  const sig = sent.headers?.["x-madarch-signature"] ?? "";
  expect(verifyWebhookSignature(SUB_ALPHA.secret, ts, sent.body ?? "", sig)).toBe(true);
  expect((await service.deliverJob(job)).status).toBe("deduplicated");
  expect(requests).toHaveLength(1);
});

test("schedules exponential retries for retryable errors and stops at maxAttempts", async () => {
  const queue = createInMemoryWebhookQueue();
  const { gateway } = mockNetwork(() => 503);
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  await service.enqueueEvent({ eventId: "evt-3", workspaceId: "ws-alpha", eventType: "node.updated", payload: {} });
  const job1 = queue.drain()[0]?.payload;
  if (!job1) throw new Error("missing job1");
  const r1 = await service.deliverJob(job1);
  expect(r1.status).toBe("retry_scheduled");
  expect(r1.nextRunAt).toBe(NOW_MS + 1_000);

  const job2 = queue.drain()[0]?.payload;
  if (!job2) throw new Error("missing job2");
  const r2 = await service.deliverJob(job2);
  expect(r2.status).toBe("retry_scheduled");
  expect(r2.nextRunAt).toBe(NOW_MS + 2_000);

  const job3 = queue.drain()[0]?.payload;
  if (!job3) throw new Error("missing job3");
  expect((await service.deliverJob(job3)).status).toBe("failed");
  expect(queue.list()).toHaveLength(0);
});

test("does not retry SSRF blocks or cross-workspace tampered jobs", async () => {
  const queue = createInMemoryWebhookQueue();
  const { gateway, requests } = mockNetwork(() => new NetworkError("SSRF_BLOCKED", "blocked"));
  const service = createOutboundWebhookService({
    network: gateway,
    queue,
    subscriptions: [SUB_ALPHA],
    now: () => NOW_MS,
  });
  await service.enqueueEvent({ eventId: "evt-4", workspaceId: "ws-alpha", eventType: "node.updated", payload: {} });
  const job = queue.drain()[0]?.payload;
  if (!job) throw new Error("missing job");

  const ssrfResult = await service.deliverJob(job);
  expect(ssrfResult.status).toBe("failed");
  expect(ssrfResult.errorCode).toBe("SSRF_BLOCKED");
  expect(queue.list()).toHaveLength(0);

  const tampered = await service.deliverJob({ ...job, workspaceId: "ws-beta" });
  expect(tampered.status).toBe("failed");
  expect(tampered.reason).toBe("WORKSPACE_MISMATCH");
  expect(requests).toHaveLength(1);
});
