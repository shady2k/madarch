import { network, type NetworkGateway } from "@madarch/contract-network";
import type { Logger, Plugin, ServiceToken } from "@madarch/plugin-api";
import { createInboundWebhookHandler, type InboundWebhookHandler, type InboundWebhookOptions } from "./inbound.ts";
import type { InboundWebhookRequest, InboundWebhookRoute, VerifiedWebhookEvent } from "./inbound-types.ts";
import { createOutboundWebhookService } from "./outbound.ts";
import {
  computeBackoffMs,
  createInMemoryWebhookQueue,
  makeDeliveryIdempotencyKey,
  type OutboundWebhookJob,
  type OutboundWebhookOptions,
  type OutboundWebhookService,
  type WebhookQueuePort,
  type WebhookSubscription,
} from "./outbound-types.ts";
import { createInMemoryReplayGuard, type ReplayGuard } from "./replay.ts";
import { signWebhookPayload, verifyWebhookSignature } from "./signature.ts";

interface WebhooksService {
  readonly inbound: InboundWebhookHandler;
  readonly outbound: OutboundWebhookService;
}

interface WebhooksPluginOptions {
  readonly routes: Readonly<Record<string, InboundWebhookRoute>>;
  readonly subscriptions: readonly WebhookSubscription[];
  readonly queue?: WebhookQueuePort;
  readonly replayGuard?: ReplayGuard;
  readonly onEvent?: (event: VerifiedWebhookEvent) => void | Promise<void>;
  readonly now?: () => number;
  readonly defaultMaxAttempts?: number;
  readonly defaultBaseDelayMs?: number;
  readonly defaultMaxDelayMs?: number;
}

export const webhooks: ServiceToken<WebhooksService> = { name: "webhooks", version: "1.0.0" };

export {
  computeBackoffMs,
  createInboundWebhookHandler,
  createInMemoryReplayGuard,
  createInMemoryWebhookQueue,
  createOutboundWebhookService,
  makeDeliveryIdempotencyKey,
  signWebhookPayload,
  verifyWebhookSignature,
};

export type { InboundWebhookRequest, OutboundWebhookJob, VerifiedWebhookEvent, WebhookQueuePort, WebhookSubscription };

function buildInboundOptions(options: WebhooksPluginOptions, log: Logger): InboundWebhookOptions {
  const base: InboundWebhookOptions = { routes: options.routes, log };
  return {
    ...base,
    ...(options.replayGuard ? { replayGuard: options.replayGuard } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
}

function buildOutboundOptions(
  options: WebhooksPluginOptions,
  gateway: NetworkGateway,
  log: Logger,
): OutboundWebhookOptions {
  const queue = options.queue ?? createInMemoryWebhookQueue();
  const base: OutboundWebhookOptions = { network: gateway, queue, subscriptions: options.subscriptions, log };
  return {
    ...base,
    ...(options.now ? { now: options.now } : {}),
    ...(options.defaultMaxAttempts !== undefined ? { defaultMaxAttempts: options.defaultMaxAttempts } : {}),
    ...(options.defaultBaseDelayMs !== undefined ? { defaultBaseDelayMs: options.defaultBaseDelayMs } : {}),
    ...(options.defaultMaxDelayMs !== undefined ? { defaultMaxDelayMs: options.defaultMaxDelayMs } : {}),
  };
}

export function createWebhooks(options: WebhooksPluginOptions): Plugin {
  return {
    manifest: { id: "webhooks", requires: [network.name], provides: [webhooks.name] },
    setup(ctx) {
      const gateway = ctx.get(network);
      if (!gateway) throw new Error("Missing network gateway");
      const inbound = createInboundWebhookHandler(buildInboundOptions(options, ctx.log));
      const outbound = createOutboundWebhookService(buildOutboundOptions(options, gateway, ctx.log));
      ctx.provide(webhooks, Object.freeze({ inbound, outbound }));
    },
  };
}
