const CN = "packages/contracts/network";
const PN = "plugins/platform/network";
const WH = "plugins/interface/webhooks";
const CN_S = "NetworkMethod,NetworkErrorCode,NetworkRequest,NetworkResponse,NetworkGateway,NetworkError,network";
const PN_S =
  "classifyBlockedIp,createNetworkGateway,createNetwork,NetworkTransport,NetworkTransportRequest,NetworkTransportResponse,ResolvedAddress";
const WH_S =
  "webhooks,createWebhooks,computeBackoffMs,createInboundWebhookHandler,createInMemoryReplayGuard,createInMemoryWebhookQueue,createOutboundWebhookService,makeDeliveryIdempotencyKey,signWebhookPayload,verifyWebhookSignature,InboundWebhookRequest,OutboundWebhookJob,VerifiedWebhookEvent,WebhookQueuePort,WebhookSubscription";
const PN_BI = { "node:dns": "builtin", "node:http": "builtin", "node:https": "builtin", "node:net": "builtin" };
const WH_BI = { "node:crypto": "builtin" };

export function networkPluginSpecs(api: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  return [
    [CN, "@madarch/contract-network", CN_S, api, {}, typeOnly],
    [PN, "@madarch/plugin-network", PN_S, `${api},${CN}`, PN_BI],
    [WH, "@madarch/plugin-webhooks", WH_S, `${api},${CN}`, WH_BI],
  ] as const;
}
