import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { expect, test } from "bun:test";
import { createInboundWebhookHandler } from "../plugins/interface/webhooks/src/inbound.ts";
import {
  INBOUND_WEBHOOK_ACTION,
  type InboundWebhookAuthorizationRequest,
  type InboundWebhookAuthorizer,
  type InboundWebhookErrorCode,
  type InboundWebhookRequest,
  type VerifiedWebhookEvent,
} from "../plugins/interface/webhooks/src/inbound-types.ts";
import { createInMemoryReplayGuard } from "../plugins/interface/webhooks/src/replay.ts";
import { signWebhookPayload } from "../plugins/interface/webhooks/src/signature.ts";

const SECRET = "whsec_test_secret_123";
const NOW_MS = 1_760_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const allowAll: InboundWebhookAuthorizer = { authorize: () => true };

interface SignOverrides {
  secret?: string;
  timestampSec?: number;
  deliveryId?: string;
  eventType?: string;
  routeKey?: string;
  extraHeaders?: Record<string, string>;
}

function signedRequest(bodyObj: GraphRow | string, ov: SignOverrides = {}): InboundWebhookRequest {
  const rawBody = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  const [ts, deliveryId, eventType, routeKey] = [
    ov.timestampSec ?? NOW_SEC,
    ov.deliveryId ?? "del-1",
    ov.eventType ?? "git.push",
    ov.routeKey ?? "gh-main",
  ];
  const sig = signWebhookPayload(
    ov.secret ?? SECRET,
    { timestampSec: ts, sourceId: "github", workspaceId: "ws-alpha", routeKey, deliveryId, eventType },
    rawBody,
  );
  const headers: Record<string, string> = {
    "x-madarch-signature": sig,
    "x-madarch-timestamp": String(ts),
    "x-madarch-delivery-id": deliveryId,
    "x-madarch-event": eventType,
    ...ov.extraHeaders,
  };
  return { routeKey, headers, rawBody };
}

function makeHandler(
  opts: {
    authorizer?: InboundWebhookAuthorizer;
    onEvent?: (e: VerifiedWebhookEvent) => void | Promise<void>;
    replayGuard?: ReturnType<typeof createInMemoryReplayGuard>;
  } = {},
) {
  const route = {
    sourceId: "github",
    workspaceId: "ws-alpha",
    secret: SECRET,
    allowedEvents: ["git.push"],
    maxSkewSeconds: 60,
  };
  return createInboundWebhookHandler({
    routes: { "gh-main": route, "gh-other": route },
    now: () => NOW_MS,
    ...(opts.authorizer ? { authorizer: opts.authorizer } : {}),
    ...(opts.replayGuard ? { replayGuard: opts.replayGuard } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
  });
}

async function expectFail(
  handler: ReturnType<typeof makeHandler>,
  req: InboundWebhookRequest,
  code: InboundWebhookErrorCode,
) {
  const res = await handler.handle(req);
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.code).toBe(code);
}

test("verified webhook attributes the configured source, not request metadata", async () => {
  const result = await makeHandler({ authorizer: allowAll }).handle(signedRequest({ ref: "refs/heads/main" }));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.event.audit.actor.id).toBe("github");
  expect(result.event.audit.via).toBe("webhook");
  expect(result.event.audit.causedBy).toBeUndefined();
});

test("accepts valid signed webhook bound to route source and workspace", async () => {
  const received: VerifiedWebhookEvent[] = [];
  const handler = makeHandler({ authorizer: allowAll, onEvent: (e) => void received.push(e) });
  const res = await handler.handle(signedRequest({ ref: "refs/heads/main" }));
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.status).toBe(202);
  expect(res.event.sourceId).toBe("github");
  expect(res.event.workspaceId).toBe("ws-alpha");
  expect(Object.isFrozen(res.event)).toBe(true);
  expect(received).toHaveLength(1);
});

test("binds signature to deliveryId, eventType, and route context", async () => {
  const handler = makeHandler({ authorizer: allowAll });
  const base = signedRequest({ ref: "main", eventType: "git.push" });
  await expectFail(
    handler,
    { ...base, headers: { ...base.headers, "x-madarch-delivery-id": "del-tampered" } },
    "INVALID_SIGNATURE",
  );
  await expectFail(
    handler,
    { ...base, headers: { ...base.headers, "x-madarch-event": "other.event" } },
    "INVALID_SIGNATURE",
  );
  await expectFail(handler, { ...base, routeKey: "gh-other" }, "INVALID_SIGNATURE");
  await expectFail(
    handler,
    signedRequest({ ref: "main", eventType: "different.event" }, { deliveryId: "d-ev" }),
    "EVENT_TYPE_MISMATCH",
  );
  await expectFail(
    handler,
    signedRequest({ ref: "main", deliveryId: "other-id" }, { deliveryId: "d-id" }),
    "DELIVERY_ID_MISMATCH",
  );
  await expectFail(
    handler,
    signedRequest({ ref: "main" }, { deliveryId: "d-nc", extraHeaders: { "x-madarch-nonce": "other" } }),
    "DELIVERY_ID_MISMATCH",
  );
  await expectFail(
    handler,
    signedRequest({ ref: "main" }, { deliveryId: "d-ms", extraHeaders: { "x-madarch-event": "" } }),
    "MISSING_EVENT_TYPE",
  );
});

test("enforces live fail-closed authorization with fixed action before executing handler", async () => {
  const received: VerifiedWebhookEvent[] = [];
  await expectFail(
    makeHandler({ onEvent: (e) => void received.push(e) }),
    signedRequest({ ref: "main" }, { deliveryId: "d-no" }),
    "ACCESS_DENIED",
  );
  let allowed = true;
  const seenAuth: InboundWebhookAuthorizationRequest[] = [];
  const handler = makeHandler({
    authorizer: { authorize: (req) => (seenAuth.push(req), allowed) },
    onEvent: (e) => void received.push(e),
  });
  expect((await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "d-ok" }))).ok).toBe(true);
  expect(seenAuth[0]?.action).toBe(INBOUND_WEBHOOK_ACTION);
  expect(seenAuth[0]?.workspaceId).toBe("ws-alpha");
  allowed = false;
  await expectFail(handler, signedRequest({ ref: "main" }, { deliveryId: "d-rev" }), "ACCESS_DENIED");
  const throwing = makeHandler({
    authorizer: {
      authorize() {
        throw new Error("down");
      },
    },
    onEvent: (e) => void received.push(e),
  });
  await expectFail(throwing, signedRequest({ ref: "main" }, { deliveryId: "d-err" }), "AUTHORIZATION_UNAVAILABLE");
  expect(received).toHaveLength(1);
});

test("releases in-flight replay claim on handler failure and commits only after success", async () => {
  let failFirst = true;
  let releaseGate: (() => void) | undefined;
  const handler = makeHandler({
    authorizer: allowAll,
    onEvent: async () => {
      if (failFirst) {
        failFirst = false;
        throw new Error("transient failure");
      }
      await new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
    },
  });
  const req = signedRequest({ ref: "main" }, { deliveryId: "del-retry" });
  await expectFail(handler, req, "HANDLER_FAILED");
  const first = handler.handle(req);
  await Promise.resolve();
  await expectFail(handler, req, "DELIVERY_IN_FLIGHT");
  releaseGate?.();
  expect((await first).ok).toBe(true);
  await expectFail(handler, req, "REPLAY_DETECTED");
});

test("rejects bad signature and enforces replay capacity", async () => {
  let clock = NOW_MS;
  const guard = createInMemoryReplayGuard({ now: () => clock, maxEntries: 1 });
  const handler = createInboundWebhookHandler({
    routes: { "gh-main": { sourceId: "github", workspaceId: "ws-alpha", secret: SECRET, maxSkewSeconds: 60 } },
    authorizer: allowAll,
    replayGuard: guard,
    now: () => clock,
  });
  await expectFail(
    handler,
    signedRequest({ ref: "main" }, { secret: "wrong", deliveryId: "del-42" }),
    "INVALID_SIGNATURE",
  );
  expect((await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-42" }))).ok).toBe(true);
  await expectFail(handler, signedRequest({ ref: "main" }, { deliveryId: "del-b" }), "REPLAY_GUARD_FULL");
  clock += 200_000;
  const ts = Math.floor(clock / 1000);
  expect((await handler.handle(signedRequest({ ref: "main" }, { deliveryId: "del-b", timestampSec: ts }))).ok).toBe(
    true,
  );
});

test("rejects invalid timestamps, mismatches, and privilege escalation", async () => {
  const handler = makeHandler({ authorizer: allowAll });
  const s = signedRequest({ ref: "main" }, { deliveryId: "d2" });
  const cases: Array<[InboundWebhookRequest, InboundWebhookErrorCode]> = [
    [signedRequest({ ref: "main" }, { timestampSec: NOW_SEC - 120 }), "TIMESTAMP_OUT_OF_WINDOW"],
    [signedRequest({ ref: "main" }, { extraHeaders: { "x-madarch-timestamp": "x" } }), "INVALID_TIMESTAMP"],
    [signedRequest({ workspaceId: "ws-beta" }, { deliveryId: "d1" }), "WORKSPACE_MISMATCH"],
    [{ ...s, sourceId: "github", headers: { ...s.headers, "x-madarch-source-id": "gitlab" } }, "SOURCE_MISMATCH"],
    [signedRequest({ operation: "graph.wipe" }, { deliveryId: "d4" }), "FORBIDDEN_FIELD"],
    [signedRequest({ nested: { permissions: ["admin"] } }, { deliveryId: "d5" }), "FORBIDDEN_FIELD"],
    [signedRequest('{"__proto__":{"admin":true}}', { deliveryId: "d6" }), "FORBIDDEN_FIELD"],
    [
      signedRequest({ ref: "main" }, { deliveryId: "d7", extraHeaders: { "x-madarch-operation": "x" } }),
      "FORBIDDEN_HEADER",
    ],
  ];
  for (const [req, code] of cases) await expectFail(handler, req, code);
});
