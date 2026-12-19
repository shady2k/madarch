import type { Plugin } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import { handler, type Assets, type WebHost } from "./http.ts";
import { shell } from "./shell.ts";
import { shellCss } from "./shell-css.ts";
import { themeCss } from "./theme-css.ts";

// Capture native Blob before rendering plugins may register DOM globals.
const NativeBlob = globalThis.Blob;

async function buildAssets(): Promise<Assets> {
  const build = await Bun.build({
    entrypoints: [new URL("./browser.ts", import.meta.url).pathname],
    target: "browser",
    minify: true,
    throw: true,
  });
  const javascript = build.outputs[0];
  if (!javascript) throw new Error("Web bundle is missing");
  return {
    javascript,
    html: new NativeBlob([shell], { type: "text/html; charset=utf-8" }),
    css: new NativeBlob([shellCss, themeCss], { type: "text/css; charset=utf-8" }),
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

export function createWeb(host: WebHost): Plugin {
  return {
    manifest: {
      id: "web",
      description: "Operations browser and HTTP gateway",
      requires: [operations.name],
      provides: [],
    },
    async setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations.v1");
      const assets = await buildAssets();
      const hostname = host.hostname ?? "127.0.0.1";
      const origin = bindOrigin(host, hostname, host.port);
      ctx.effect(() => {
        const server = Bun.serve({
          port: host.port,
          hostname,
          maxRequestBodySize: 1024 * 1024,
          fetch: handler(host, assets, ops, origin),
        });
        ctx.log.log("web.listening", { origin });
        return () => server.stop(true);
      });
    },
  };
}
