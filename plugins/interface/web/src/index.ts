import { t } from "./messages.ts";
import type { UiToken } from "@madarch/contract-ui";
import type { Plugin } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import { handler, type Assets, type WebHost } from "./http.ts";
import { FACET_CLASSES } from "@madarch/contract-ui";
import { buildPlatformAssets } from "./platform-assets.ts";
import { shell } from "./shell.ts";
import { jsBlob } from "./prebuilt-assets.ts";
import { bundle, uiAssets } from "./ui-assets.ts";

async function buildLocalization(host: WebHost): Promise<Blob | undefined> {
  if (host.prebuilt?.localization !== undefined) return jsBlob(host.prebuilt.localization);
  return host.localizationEntry ? bundle(host.localizationEntry) : undefined;
}

async function buildAssets(host: WebHost): Promise<Assets> {
  const shellCode = host.prebuilt?.shell;
  const [javascript, platform, localization] = await Promise.all([
    shellCode !== undefined
      ? Promise.resolve(jsBlob(shellCode))
      : bundle(new URL("./browser.ts", import.meta.url).pathname),
    buildPlatformAssets(host.prebuilt?.platformRuntime),
    buildLocalization(host),
  ]);
  const assets = new Map(platform);
  if (localization) assets.set("/localization.js", localization);
  return {
    javascript,
    html: new Blob([shell], { type: "text/html; charset=utf-8" }),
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

export function createWeb(host: WebHost, slots: readonly UiToken[] = []): Plugin {
  const tokens = [...slots];
  let shellAssets: Promise<Assets> | undefined;
  return {
    manifest: {
      id: "web",
      description: t("operations-browser-and-http-gateway"),
      requires: [operations.name],
      optional: tokens,
      provides: [],
    },
    async setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations");
      const assets = await (shellAssets ??= buildAssets(host).catch((error: unknown) => {
        shellAssets = undefined;
        throw error;
      }));
      const ui = uiAssets(() => tokens.map((token) => ctx.get(token)), Object.values(FACET_CLASSES), host.prebuilt);
      const hostname = host.hostname ?? "127.0.0.1";
      const origin = bindOrigin(host, hostname, host.port);
      ctx.effect(() => {
        const server = Bun.serve({
          port: host.port,
          hostname,
          maxRequestBodySize: 1024 * 1024,
          fetch: handler(host, assets, ops, origin, ui),
        });
        ctx.log.log("web.listening", { origin });
        return () => server.stop(true);
      });
    },
  };
}
