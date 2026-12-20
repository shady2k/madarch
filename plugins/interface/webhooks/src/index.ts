import { network, type NetworkGateway } from "@madarch/contract-network";
import type { Logger, Plugin, ServiceToken } from "@madarch/plugin-api";
import type { WebhookDeliveryStore } from "./delivery-store.ts";
import { createInboundWebhookHandler, type InboundWebhookHandler, type InboundWebhookOptions } from "./inbound.ts";
import type { InboundWebhookAuthorizer, InboundWebhookRoute, VerifiedWebhookEvent } from "./inbound-types.ts";
import { createOutboundWebhookService } from "./outbound.ts";
import {
  createInMemoryWebhookQueue,
  type OutboundWebhookOptions,
  type OutboundWebhookService,
  type WebhookQueuePort,
  type WebhookSubscription,
} from "./outbound-types.ts";
import type { ReplayGuard } from "./replay.ts";

interface WebhooksService {
  readonly inbound: InboundWebhookHandler;
  readonly outbound: OutboundWebhookService;
}

interface WebhooksPluginOptions {
  readonly routes: Readonly<Record<string, InboundWebhookRoute>>;
  readonly subscriptions: readonly WebhookSubscription[];
  readonly authorizer?: InboundWebhookAuthorizer;
  readonly queue?: WebhookQueuePort;
  readonly deliveryStore?: WebhookDeliveryStore;
  readonly deliveryLeaseMs?: number;
  readonly replayGuard?: ReplayGuard;
  readonly onEvent?: (event: VerifiedWebhookEvent) => void | Promise<void>;
  readonly now?: () => number;
  readonly defaultMaxAttempts?: number;
  readonly defaultBaseDelayMs?: number;
  readonly defaultMaxDelayMs?: number;
}

export const webhooks: ServiceToken<WebhooksService> = { name: "webhooks", version: "1.0.0" };

function buildInboundOptions(options: WebhooksPluginOptions, log: Logger): InboundWebhookOptions {
  const base: InboundWebhookOptions = { routes: options.routes, log };
  return {
    ...base,
    ...(options.authorizer ? { authorizer: options.authorizer } : {}),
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
    ...(options.deliveryStore ? { deliveryStore: options.deliveryStore } : {}),
    ...(options.deliveryLeaseMs !== undefined ? { deliveryLeaseMs: options.deliveryLeaseMs } : {}),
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
