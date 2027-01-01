import { allowsHttp, isLocalHostname } from "./cli-profile.ts";
import { createContractValidator } from "@madarch/plugin-contract-validator";
import { platformEvents } from "@madarch/contract-queue";
import { operations } from "@madarch/contract-operations";
import { mcp } from "@madarch/contract-mcp";
import { auth, pairingResolved } from "@madarch/contract-auth";
import { eventLog } from "@madarch/contract-event-log";
import { uiInputStamp } from "./web-input-stamp.ts";
import { createKernel } from "@madarch/kernel";
import { uiExtensions, type UiModule } from "@madarch/contract-ui";
import { localizationAssets } from "@madarch/contract-localization";
import { createI18n } from "@madarch/plugin-i18n";
import { createOperations } from "@madarch/plugin-operations";
import { archifyBridgeHash } from "@madarch/plugin-archify";
import { createWeb } from "@madarch/plugin-web";
import { buildShaOption } from "./build-info-macro.ts" with { type: "macro" };
import { readHost, type Host as AppHost } from "./host.ts";
import { workspaceUiContribution, workspaceUiPlugins } from "./web-plugins.ts";

type Host = Parameters<typeof createWeb>[0];
type WebKernel = Pick<ReturnType<typeof createKernel>, "health" | "manifests"> &
  Partial<Pick<ReturnType<typeof createKernel>, "observability">>;
type PrebuiltUiAssets = NonNullable<Host["prebuilt"]>;

const COMPILED_BUILD_SHA = buildShaOption();

function browserSubscriptions(plugins: ReturnType<typeof workspaceUiPlugins>["plugins"]) {
  return plugins.flatMap(({ manifest }) =>
    [...manifest.requires, ...(manifest.optional ?? [])]
      .filter(({ name }) => name === platformEvents.name)
      .flatMap(({ extensions }) => extensions ?? [])
      .map((extension) => ({ owner: manifest.id, extension })),
  );
}

type WorkspaceHost = Pick<
  Host,
  | "health"
  | "plugins"
  | "prebuilt"
  | "buildSha"
  | "subscribeAccess"
  | "subscribePlugins"
  | "uiContribution"
  | "isUiSlotEnabled"
  | "pairingIdentity"
  | "ownerScope"
  | "mcpScope"
  | "isMcpEnabled"
  | "eventWorkspace"
  | "eventSubscriptions"
> &
  ReturnType<typeof pairingOptions>;

function workspaceWeb(host: WorkspaceHost, mcp: boolean) {
  const { plugins, slots, grants } = workspaceUiPlugins();
  const webPlugin = createWeb(
    {
      ...COMPILED_BUILD_SHA,
      ...host,
      auditAuthLog: mcp,
      sandboxScriptHashes: [archifyBridgeHash],
      eventSubscriptions: browserSubscriptions(plugins),
      compileEventPayload: createContractValidator().compile,
      ...(host.prebuilt ? {} : { uiInputStamp }),
      ...(process.env.MADARCH_LOCALE_OVERLAY ? { localeOverlay: process.env.MADARCH_LOCALE_OVERLAY } : {}),
      port: Number(process.env.MADARCH_WEB_PORT ?? 7823),
      hostname: process.env.MADARCH_WEB_HOST ?? "127.0.0.1",
      rootComponentId: "ui.shell",
      ...(process.env.MADARCH_WEB_ORIGIN ? { origin: process.env.MADARCH_WEB_ORIGIN } : {}),
    },
    slots,
    true,
    mcp,
  );
  return {
    plugins: [...plugins, createI18n(), webPlugin],
    slots,
    grants: localizationGrants(grants, mcp, browserSubscriptions(plugins)),
  };
}

function localizationGrants(
  grants: ReturnType<typeof workspaceUiPlugins>["grants"],
  mcpEnabled = false,
  subscriptions: ReturnType<typeof browserSubscriptions> = [],
) {
  const mcpTokens = mcpEnabled ? [auth, mcp, eventLog] : [auth];
  return {
    ...grants,
    i18n: { provide: [localizationAssets] },
    web: {
      ...grants.web,
      read: [
        ...grants.web.read,
        localizationAssets,
        {
          ...platformEvents,
          extensions: [
            ...subscriptions.map(({ extension }) => extension),
            { slot: "event.subscription", id: pairingResolved.id, eventVersion: pairingResolved.eventVersion },
          ],
        },
        ...mcpTokens,
      ],
    },
  };
}

export async function collectPrebuiltUi(): Promise<void> {
  const { plugins, slots, grants } = workspaceUiPlugins();
  let collected: PrebuiltUiAssets | undefined;
  const ops = createOperations({ host: readHost({}), providers: [] });
  const web = createWeb(
    {
      health: () => ({ live: true, ready: true }),
      plugins: () => [],
      port: 0,
      collectPrebuilt: (assets) => {
        collected = assets;
      },
    },
    slots,
    true,
  );
  const uiSlotNames = new Set(slots.map((s) => s.name));
  const kernel = createKernel({
    plugins: [ops, ...plugins, createI18n(), web],
    grants: { ...localizationGrants(grants), operations: { read: [], provide: [operations] } },
    inspectExtensions: ({ name }) =>
      uiSlotNames.has(name) ? (value) => uiExtensions(value as UiModule | readonly UiModule[]) : undefined,
  });
  await kernel.start();
  await kernel.stop();
  if (!collected) throw new Error("Web asset collector produced no output");
  process.stdout.write(JSON.stringify(collected));
}

function workspaceScope(access: AppHost | undefined) {
  const current = access?.current();
  if (!current?.workspaceId || !current.revision || current.signal.aborted) return undefined;
  return {
    workspaceId: current.workspaceId,
    revision: current.revision,
    ...(current.principal.id ? { ownerId: current.principal.id } : {}),
  };
}

export const webForServe = (
  serve: boolean,
  prebuilt: Pick<Host, "prebuilt">,
  getKernel: () => WebKernel,
  subscribeAccess: NonNullable<Host["subscribeAccess"]>,
  isUiSlotEnabled?: Host["isUiSlotEnabled"],
  access?: AppHost,
  mcp = false,
  isMcpEnabled?: Host["isMcpEnabled"],
  activeTemplate?: () => string | undefined,
) => {
  if (!serve) return undefined;
  const host = {
    subscribeAccess,
    ...(access ? { eventWorkspace: () => workspaceScope(access)?.workspaceId } : {}),
    subscribePlugins: (listener: () => void) =>
      getKernel().observability?.logs.subscribe(({ message, fields }) => {
        if (message === "kernel.plugins-published" && fields.plugin === "kernel") listener();
      }) ?? (() => {}),
    ...pairingOptions(access),
    ...(access
      ? {
          ownerScope: () => {
            const a = access.current();
            if (a.signal.aborted || !a.principal.id || !a.revision) return undefined;
            return { workspaceId: a.workspaceId, revision: a.revision, ownerId: a.principal.id };
          },
        }
      : {}),
    uiContribution: (item: UiModule) => workspaceUiContribution(item, activeTemplate?.()),
    ...(isUiSlotEnabled ? { isUiSlotEnabled } : {}),
    ...(isMcpEnabled ? { isMcpEnabled } : {}),
    ...(mcp ? { mcpScope: () => workspaceScope(access) } : {}),
    health: () => getKernel().health(),
    plugins: () => getKernel().manifests(),
    ...prebuilt,
  };
  return workspaceWeb(host, mcp);
};

function pairingIdentity(host: AppHost) {
  const a = host.current();
  if (
    !a.workspaceId ||
    !a.revision ||
    !a.principal.id ||
    a.signal.aborted ||
    !a.permissions.includes("workspace.write")
  )
    return undefined;
  return { workspaceId: a.workspaceId, revision: a.revision, ownerId: a.principal.id };
}

function pairingOrigin() {
  return new URL(process.env.MADARCH_WEB_ORIGIN ?? "http://127.0.0.1");
}

function localListener() {
  return isLocalHostname(process.env.MADARCH_WEB_HOST ?? "127.0.0.1");
}

function pairingOptions(access: AppHost | undefined) {
  const approval = process.env.MADARCH_PAIRING_APPROVAL;
  if (!access) return {};
  if (approval !== undefined && !/^[!-~]{32,256}$/.test(approval))
    throw new Error("Invalid pairing approval configuration");
  const url = pairingOrigin();
  if (url.protocol === "http:" && !allowsHttp(url.hostname))
    throw new Error("Pairing requires HTTPS for public origins");
  return {
    ...(approval === undefined
      ? { allowLocalOwnerLogin: localListener() && isLocalHostname(url.hostname) }
      : { pairingApproval: approval }),
    pairingIdentity: () => pairingIdentity(access),
  };
}
