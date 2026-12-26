import type { UiToken } from "@madarch/contract-ui";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { localizationAssets, localizationAssetPath } from "@madarch/contract-localization";
import { platformEvents } from "@madarch/contract-queue";
import { operations } from "@madarch/contract-operations";
import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
import { auth, pairingResolved } from "@madarch/contract-auth";
import { eventLog as eventLogToken } from "@madarch/contract-event-log";
import { mcp as mcpToken } from "@madarch/contract-mcp";
import type { McpRoute } from "./mcp-route.ts";
import type { AuthAudit } from "./auth-audit.ts";
import type { OAuthRoute } from "./oauth-route.ts";
import { handler, type Assets, type WebHost } from "./http.ts";
import { FACET_CLASSES, SIDEBAR_CLASSES } from "@madarch/contract-ui";
import { buildPlatformAssets } from "./platform-assets.ts";
import { shell } from "./shell.ts";
import { jsBlob } from "./prebuilt-assets.ts";
import { uiAssets } from "./ui-assets.ts";
import { bundle } from "./bundle-store.ts";
import { OUTLINE_LABEL_CLASSES, OUTLINE_LAYER_CLASSES } from "./inspection-classes.ts";
import { buildPrebuiltUiAssets } from "./build-prebuilt.ts";

const SHELL_ENTRY = new URL("./browser.ts", import.meta.url).pathname;

function buildLocalization(host: WebHost, entry: string | undefined): Promise<Blob> | undefined {
  if (!entry) return undefined;
  return host.prebuilt ? Promise.resolve(jsBlob(host.prebuilt.localization)) : bundle(entry);
}

async function buildAssets(host: WebHost, entry?: string): Promise<Assets> {
  const shellCode = host.prebuilt?.shell;
  const [javascript, platform, localization] = await Promise.all([
    shellCode !== undefined ? Promise.resolve(jsBlob(shellCode)) : bundle(SHELL_ENTRY),
    buildPlatformAssets(host.prebuilt?.platformRuntime),
    buildLocalization(host, entry),
  ]);
  const assets = new Map(platform);
  if (localization) assets.set(localizationAssetPath, localization);
  return {
    javascript,
    html: new Blob([shell(false, undefined, Boolean(host.ownerScope))], { type: "text/html; charset=utf-8" }),
    ...(localization
      ? {
          localizedHtml: new Blob([shell(true, undefined, Boolean(host.ownerScope))], {
            type: "text/html; charset=utf-8",
          }),
        }
      : {}),
    platform: assets,
  };
}

function bindOrigin(host: WebHost, hostname: string, port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid web port");
  if (host.origin) {
    const url = new URL(host.origin);
    if (!["http:", "https:"].includes(url.protocol) || host.origin !== url.origin)
      throw new Error("Invalid web origin");
    return url.origin;
  }
  if (hostname !== "127.0.0.1") throw new Error("Set MADARCH_WEB_ORIGIN to bind outside loopback");
  return `http://127.0.0.1:${String(port)}`;
}

async function collectInto(
  host: WebHost,
  localizationEntry: string | undefined,
  slotValues: () => readonly {
    readonly owner: string;
    readonly value:
      | import("@madarch/contract-ui").UiModule
      | readonly import("@madarch/contract-ui").UiModule[]
      | undefined;
  }[],
): Promise<void> {
  const built = await buildPrebuiltUiAssets(slotValues(), {
    shellEntry: SHELL_ENTRY,
    ...(localizationEntry ? { localizationEntry } : {}),
  });
  host.collectPrebuilt?.(built);
}

function webOptional(tokens: readonly UiToken[], localization: boolean, mcp: boolean, audit: boolean) {
  const localized = localization ? [localizationAssets] : [];
  const mcpTokens = mcp ? [auth, mcpToken] : [auth];
  return [...tokens, ...localized, ...mcpTokens, ...(audit ? [eventLogToken] : [])];
}

export function createWeb(host: WebHost, slots: readonly UiToken[] = [], localization = false, mcp = false): Plugin {
  const tokens = [...slots];
  return {
    manifest: {
      version: "0.1.0",
      id: "web",
      requires: [operations],
      optional: [...webOptional(tokens, localization, mcp, Boolean(host.auditAuthLog)), ...eventsCapability(host)],
      provides: [],
    },
    setup: (ctx) => setupWeb(ctx, host, tokens, localization, mcp),
  };
}

function eventsCapability(host: WebHost) {
  return host.eventSubscriptions?.length
    ? [
        {
          ...platformEvents,
          extensions: [
            ...host.eventSubscriptions.map(({ extension }) => extension),
            { slot: "event.subscription", id: pairingResolved.id, eventVersion: pairingResolved.eventVersion },
          ],
        },
      ]
    : [];
}

const webHostname = (host: WebHost) => host.hostname ?? "127.0.0.1";

async function setupWeb(
  ctx: PluginContext,
  host: WebHost,
  tokens: readonly UiToken[],
  localization: boolean,
  mcp: boolean,
) {
  const ops = ctx.get(operations);
  if (!ops) throw new Error("Missing operations");
  const slotValues = () => tokens.map((token) => ({ owner: token.name, value: ctx.get(token) }));
  const provider = localization ? ctx.get(localizationAssets) : undefined;
  if (host.collectPrebuilt) return collectInto(host, provider?.entry, slotValues);
  const assets = await buildAssets(host, provider?.entry);
  const ui = liveAssets(host, slotValues);
  const hostname = webHostname(host);
  const origin = bindOrigin(host, hostname, host.port);
  const audit = authAudit(host, ctx);
  const route = mcp ? mcpRouting(host, ops, ctx, origin, audit) : undefined;
  const oauthRoute = route ? oauthRouting(route, ctx, origin) : undefined;
  serveWeb(
    ctx,
    host.port,
    hostname,
    origin,
    ui,
    handler(
      withEventSource(host, ctx),
      assets,
      ops,
      origin,
      ui,
      () => provider !== undefined && ctx.get(localizationAssets) === provider,
      route,
      oauthRoute,
      () => ctx.get(auth),
      ctx.withSpan,
      audit,
    ),
  );
}

function authAudit(host: WebHost, ctx: PluginContext): AuthAudit | undefined {
  if (!host.auditAuthLog) return undefined;
  const log = ctx.get(eventLogToken);
  if (!log) return undefined;
  return {
    auth: () => ctx.get(auth),
    log,
    ...(host.eventWorkspace ? { workspace: host.eventWorkspace } : {}),
  };
}

const withEventSource = (host: WebHost, ctx: PluginContext): WebHost => ({
  ...host,
  eventSource: () => (host.eventSubscriptions?.length ? ctx.get(platformEvents) : undefined),
});

function serveWeb(
  ctx: PluginContext,
  port: number,
  hostname: string,
  origin: string,
  ui: ReturnType<typeof liveAssets>,
  fetch: ReturnType<typeof handler>,
) {
  ctx.effect(() => {
    const server = Bun.serve({ port, hostname, maxRequestBodySize: 1024 * 1024, fetch });
    ctx.log.log("web.listening", { origin });
    return () => {
      ui.close();
      return server.stop(true);
    };
  });
}

function entityDescriptors(ops: Operations): readonly (OperationDescriptor | undefined)[] {
  return ops.describeAll?.() ?? ops.list().map((name) => ops.describe(name));
}
function entityTypes(ops: Operations): readonly string[] {
  const types = entityDescriptors(ops).flatMap((descriptor) =>
    descriptor?.registeredEntityKind ? [descriptor.registeredEntityKind] : [],
  );
  return [...new Set(types)].sort();
}
function legacyAlias(
  descriptor: OperationDescriptor | undefined,
  known: ReadonlySet<string>,
): readonly [string, string] | undefined {
  const kind = descriptor?.registeredEntityKind;
  const legacy = descriptor?.name.split(".")[0];
  return kind && legacy && legacy !== kind && !known.has(legacy) ? [legacy, kind] : undefined;
}
function entityAliases(ops: Operations): Readonly<Record<string, string>> {
  const known = new Set(entityTypes(ops));
  const aliases = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const descriptor of entityDescriptors(ops)) {
    const entry = legacyAlias(descriptor, known);
    if (!entry) continue;
    const [legacy, kind] = entry;
    const existing = aliases.get(legacy);
    if (existing === undefined) aliases.set(legacy, kind);
    else if (existing !== kind) conflicts.add(legacy);
  }
  return Object.fromEntries([...aliases].filter(([legacy]) => !conflicts.has(legacy)));
}

function oauthRouting(route: McpRoute, ctx: PluginContext, origin: string): OAuthRoute {
  return {
    auth: () => ctx.get(auth),
    ...(route.scope ? { scope: route.scope } : {}),
    types: () => entityTypes(route.ops),
    aliases: () => entityAliases(route.ops),
    resource: route.resource,
    origin,
  };
}

function mcpRouting(host: WebHost, ops: Operations, ctx: PluginContext, origin: string, audit?: AuthAudit): McpRoute {
  return {
    ops,
    services: { auth: () => ctx.get(auth), mcp: () => ctx.get(mcpToken) },
    ...(host.mcpScope ? { scope: () => (host.isMcpEnabled?.() === false ? undefined : host.mcpScope?.()) } : {}),
    ...(audit ? { audit } : {}),
    resource: `https://${new URL(origin).host}/mcp`,
    metadataUrl: `https://${new URL(origin).host}/.well-known/oauth-protected-resource`,
  };
}

function liveAssets(host: WebHost, slotValues: Parameters<typeof collectInto>[2]) {
  const available = () => slotValues().filter(({ owner }) => host.isUiSlotEnabled?.(owner) ?? true);
  return uiAssets(
    available,
    [...Object.values(FACET_CLASSES), ...Object.values(SIDEBAR_CLASSES), OUTLINE_LAYER_CLASSES, OUTLINE_LABEL_CLASSES],
    host.prebuilt,
    host.uiInputStamp,
    host.subscribeAccess,
    host.subscribePlugins,
  );
}
