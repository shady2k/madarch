import { eventLog } from "@madarch/contract-event-log";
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
  readonly journal?: boolean;
  readonly workspaceEnabled?: (workspaceId: string) => boolean;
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

function gateWorkspace(service: WebhooksService, options: WebhooksPluginOptions): WebhooksService {
  const { workspaceEnabled } = options;
  if (!workspaceEnabled) return service;
  return {
    inbound: {
      handle: (request) => {
        const route = Object.hasOwn(options.routes, request.routeKey) ? options.routes[request.routeKey] : undefined;
        if (route && !workspaceEnabled(route.workspaceId))
          return Promise.resolve({
            ok: false,
            status: 404,
            code: "ROUTE_NOT_FOUND",
            message: "Webhook route not found",
          });
        return service.inbound.handle(request);
      },
    },
    outbound: {
      enqueueEvent: (event) =>
        workspaceEnabled(event.workspaceId)
          ? service.outbound.enqueueEvent(event)
          : Promise.resolve({ enqueued: 0, deduplicated: 0, skipped: 1, jobKeys: [] }),
      deliverJob: (job) =>
        workspaceEnabled(job.workspaceId)
          ? service.outbound.deliverJob(job)
          : Promise.resolve({
              status: "failed",
              idempotencyKey: job.idempotencyKey,
              attempts: job.attempt,
              reason: "PLUGIN_DISABLED",
            }),
    },
  };
}

function inboundOptions(options: WebhooksPluginOptions, ctx: Parameters<Plugin["setup"]>[0]) {
  const journal = options.journal ? ctx.get(eventLog) : undefined;
  if (options.journal && !journal) throw new Error("Missing event journal");
  return buildInboundOptions(
    {
      ...options,
      async onEvent(event) {
        const { workspaceId, sourceId, deliveryId, eventType, audit, receivedAt } = event;
        if (journal)
          await journal.append(
            [
              {
                id: JSON.stringify(["webhook", sourceId, deliveryId]),
                workspaceId,
                topic: "webhook.received",
                audit,
                summary: eventType,
                payload: null,
                occurredAt: receivedAt,
              },
            ],
            ctx.signal,
          );
        await options.onEvent?.(event);
      },
    },
    ctx.log,
  );
}
const WEBHOOK_EVENTS = [
  {
    slot: "event",
    id: "webhook.received",
    description: "An inbound webhook delivery was received",
    triggerable: false,
    locales: {
      en: { title: "Webhook received", description: "An inbound webhook delivery was received" },
      ru: { title: "Получен вебхук" },
    },
  },
] as const;

export function createWebhooks(options: WebhooksPluginOptions): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "webhooks",
      requires: [network, ...(options.journal ? [eventLog] : [])],
      provides: [{ ...webhooks, extensions: options.journal ? WEBHOOK_EVENTS : [] }],
    },
    setup(ctx) {
      const gateway = ctx.get(network);
      if (!gateway) throw new Error("Missing network gateway");
      const inbound = createInboundWebhookHandler(inboundOptions(options, ctx));
      const outbound = createOutboundWebhookService(buildOutboundOptions(options, gateway, ctx.log));
      ctx.provide(webhooks, Object.freeze(gateWorkspace({ inbound, outbound }, options)));
    },
  };
}
