import { localizationEntry } from "@madarch/plugin-i18n";
import { createWeb } from "@madarch/plugin-web";
import { prebuiltWebOption } from "./ui-bundle-macro.ts" with { type: "macro" };
import { workspaceUiPlugins } from "./web-plugins.ts";

type Host = Parameters<typeof createWeb>[0];

export function workspaceWeb(host: Pick<Host, "health" | "plugins">) {
  const { plugins, slots, grants } = workspaceUiPlugins();
  const webPlugin = createWeb(
    {
      ...host,
      localizationEntry,
      ...(process.env.MADARCH_LOCALE_OVERLAY ? { localeOverlay: process.env.MADARCH_LOCALE_OVERLAY } : {}),
      port: Number(process.env.MADARCH_WEB_PORT ?? 7823),
      hostname: process.env.MADARCH_WEB_HOST ?? "127.0.0.1",
      rootComponentId: "ui.shell",
      ...(process.env.MADARCH_WEB_ORIGIN ? { origin: process.env.MADARCH_WEB_ORIGIN } : {}),
      ...prebuiltWebOption(),
    },
    slots,
  );
  return { plugins: [...plugins, webPlugin], grants };
}
