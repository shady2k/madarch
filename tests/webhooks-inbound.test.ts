import { expect, test } from "bun:test";
import {
  createInboundWebhookHandler,
  createInMemoryReplayGuard,
  signWebhookPayload,
  type InboundWebhookRequest,
  type VerifiedWebhookEvent,
} from "../plugins/interface/webhooks/src/index.ts";
import type { InboundWebhookErrorCode } from "../plugins/interface/webhooks/src/inbound-types.ts";

const SECRET = "whsec_test_secret_123";
const NOW_MS = 1_760_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);

interface SignOverrides {
  secret?: string;
  timestampSec?: number;
  deliveryId?: string;
  eventType?: string;
  extraHeaders?: Record<string, string>;
}

function signedRequest(
  bodyObj: Record<string, unknown> | string,
  overrides: SignOverrides = {},
): InboundWebhookRequest {
  const rawBody = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  const ts = overrides.timestampSec ?? NOW_SEC;
  const sig = signWebhookPayload(overrides.secret ?? SECRET, ts, rawBody);
  const headers: Record<string, string> = {
    "x-madarch-signature": sig,
    "x-madarch-timestamp": String(ts),
    "x-madarch-delivery-id": overrides.deliveryId ?? "del-1",
    "x-madarch-event": overrides.eventType ?? "git.push",
    ...overrides.extraHeaders,
  };
  return { routeKey: "gh-main", headers, rawBody };
}

function makeHandler(maxSkewSeconds = 60, onEvent?: (event: VerifiedWebhookEvent) => void) {
  return createInboundWebhookHandler({
    routes: {
      "gh-main": {
        sourceId: "github",
        workspaceId: "ws-alpha",
        secret: SECRET,
        allowedEvents: ["git.push"],
        maxSkewSeconds,
      },
    },
    now: () => NOW_MS,
    ...(onEvent ? { onEvent } : {}),
  });
}

test("accepts valid signed webhook bound to route source and workspace", async () => {
  const received: VerifiedWebhookEvent[] = [];
  const handler = makeHandler(60, (event) => {
    received.push(event);
  });
  const res = await handler.handle(signedRequest({ ref: "refs/heads/main" }));
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.status).toBe(202);
  expect(res.event.sourceId).toBe("github");
  expect(res.event.workspaceId).toBe("ws-alpha");
  expect(Object.isFrozen(res.event)).toBe(true);
  expect(received).toHaveLength(1);
});

test("rejects bad signature without poisoning replay guard", async () => {
  const handler = makeHandler();
  const bad = await handler.handle(signedRequest({ ref: "main" }, { secret: "wrong-secret", deliveryId: "del-42" }));
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.code).toBe("INVALID_SIGNATURE");

  const good = await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-42" }));
  expect(good.ok).toBe(true);
});

test("rejects replayed deliveryId within window and enforces replay capacity", async () => {
  let clock = NOW_MS;
  const guard = createInMemoryReplayGuard({ now: () => clock, maxEntries: 1 });
  const handler = createInboundWebhookHandler({
    routes: { "gh-main": { sourceId: "github", workspaceId: "ws-alpha", secret: SECRET, maxSkewSeconds: 60 } },
    replayGuard: guard,
    now: () => clock,
  });
  expect((await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-a" }))).ok).toBe(true);

  const replay = await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-a" }));
  expect(replay.ok).toBe(false);
  if (!replay.ok) expect(replay.code).toBe("REPLAY_DETECTED");

  const full = await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-b" }));
  expect(full.ok).toBe(false);
  if (!full.ok) expect(full.code).toBe("REPLAY_GUARD_FULL");

  clock += 200_000;
  const ts = Math.floor(clock / 1000);
  expect((await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-b", timestampSec: ts }))).ok).toBe(
    true,
  );
});

test("rejects timestamp outside replay window and malformed timestamp", async () => {
  const handler = makeHandler();
  const stale = await handler.handle(signedRequest({ ref: "main" }, { timestampSec: NOW_SEC - 120 }));
  expect(stale.ok).toBe(false);
  if (!stale.ok) expect(stale.code).toBe("TIMESTAMP_OUT_OF_WINDOW");

  const future = await handler.handle(signedRequest({ ref: "main" }, { timestampSec: NOW_SEC + 120 }));
  expect(future.ok).toBe(false);
  if (!future.ok) expect(future.code).toBe("TIMESTAMP_OUT_OF_WINDOW");

  const invalid = await handler.handle(
    signedRequest({ ref: "main" }, { extraHeaders: { "x-madarch-timestamp": "not-a-number" } }),
  );
  expect(invalid.ok).toBe(false);
  if (!invalid.ok) expect(invalid.code).toBe("INVALID_TIMESTAMP");
});

test("blocks foreign workspace, foreign source, arbitrary operation, and privilege escalation", async () => {
  const handler = makeHandler();
  const cases: Array<[InboundWebhookRequest, InboundWebhookErrorCode]> = [
    [signedRequest({ workspaceId: "ws-beta" }, { deliveryId: "d1" }), "WORKSPACE_MISMATCH"],
    [
      signedRequest({ ref: "main" }, { deliveryId: "d2", extraHeaders: { "x-madarch-workspace-id": "ws-beta" } }),
      "WORKSPACE_MISMATCH",
    ],
    [signedRequest({ sourceId: "gitlab" }, { deliveryId: "d3" }), "SOURCE_MISMATCH"],
    [signedRequest({ operation: "graph.wipe" }, { deliveryId: "d4" }), "FORBIDDEN_FIELD"],
    [signedRequest({ nested: { permissions: ["admin"] } }, { deliveryId: "d5" }), "FORBIDDEN_FIELD"],
    [signedRequest('{"__proto__":{"admin":true}}', { deliveryId: "d6" }), "FORBIDDEN_FIELD"],
    [
      signedRequest({ ref: "main" }, { deliveryId: "d7", extraHeaders: { "x-madarch-operation": "fill.run" } }),
      "FORBIDDEN_HEADER",
    ],
  ];
  for (const [req, code] of cases) {
    const res = await handler.handle(req);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe(code);
  }
});
