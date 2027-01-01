import {
  INBOUND_WEBHOOK_ACTION,
  type InboundWebhookAuthorizer,
  type InboundWebhookResult,
  type InboundWebhookRoute,
} from "./inbound-types.ts";
import { failInbound } from "./inbound-validate.ts";

export async function authorizeInbound(
  authorizer: InboundWebhookAuthorizer | undefined,
  routeKey: string,
  route: InboundWebhookRoute,
  meta: { deliveryId: string; eventType: string },
): Promise<InboundWebhookResult | undefined> {
  if (!authorizer) return failInbound(403, "ACCESS_DENIED", "Webhook authorizer is not configured");
  try {
    const req = {
      action: INBOUND_WEBHOOK_ACTION,
      routeKey,
      sourceId: route.sourceId,
      workspaceId: route.workspaceId,
      ...meta,
    };
    const allowed = await authorizer.authorize(req);
    return Object.is(allowed, true)
      ? undefined
      : failInbound(403, "ACCESS_DENIED", "Webhook delivery is not authorized");
  } catch {
    return failInbound(503, "AUTHORIZATION_UNAVAILABLE", "Webhook authorization check failed");
  }
}
