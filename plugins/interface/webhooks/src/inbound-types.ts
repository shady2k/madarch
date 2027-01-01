import type { Audit } from "@madarch/contract-audit";
export const INBOUND_WEBHOOK_ACTION = "webhook.inbound.receive" as const;

export interface InboundWebhookAuthorizationRequest {
  readonly action: typeof INBOUND_WEBHOOK_ACTION;
  readonly routeKey: string;
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly eventType: string;
  readonly deliveryId: string;
}

export interface InboundWebhookAuthorizer {
  authorize(req: InboundWebhookAuthorizationRequest): boolean | Promise<boolean>;
}

export interface InboundWebhookRoute {
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly secret: string;
  readonly allowedEvents?: readonly string[];
  readonly maxBodyBytes?: number;
  readonly maxSkewSeconds?: number;
}

export interface InboundWebhookRequest {
  readonly routeKey: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string | Uint8Array;
  readonly sourceId?: string;
  readonly workspaceId?: string;
}

export type WebhookJson = null | boolean | number | string | WebhookJson[] | WebhookPayload;
export interface WebhookPayload {
  readonly [key: string]: WebhookJson;
}

export interface VerifiedWebhookEvent {
  readonly audit: Audit;
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly deliveryId: string;
  readonly eventType: string;
  readonly timestamp: number;
  readonly payload: WebhookPayload;
  readonly receivedAt: string;
}

export type InboundWebhookErrorCode =
  | "ROUTE_NOT_FOUND"
  | "BODY_TOO_LARGE"
  | "INVALID_TIMESTAMP"
  | "TIMESTAMP_OUT_OF_WINDOW"
  | "MISSING_SIGNATURE"
  | "INVALID_SIGNATURE"
  | "MISSING_DELIVERY_ID"
  | "DELIVERY_ID_MISMATCH"
  | "MISSING_EVENT_TYPE"
  | "EVENT_TYPE_MISMATCH"
  | "INVALID_PAYLOAD"
  | "SOURCE_MISMATCH"
  | "WORKSPACE_MISMATCH"
  | "EVENT_NOT_ALLOWED"
  | "FORBIDDEN_FIELD"
  | "FORBIDDEN_HEADER"
  | "ACCESS_DENIED"
  | "AUTHORIZATION_UNAVAILABLE"
  | "DELIVERY_IN_FLIGHT"
  | "HANDLER_FAILED"
  | "REPLAY_DETECTED"
  | "REPLAY_GUARD_FULL";

export type InboundWebhookResult =
  | { readonly ok: true; readonly status: 202; readonly event: VerifiedWebhookEvent }
  | { readonly ok: false; readonly status: number; readonly code: InboundWebhookErrorCode; readonly message: string };
