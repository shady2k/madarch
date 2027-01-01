import { UI_HOST_RELOAD_MODULE } from "./live-reload-script.ts";
import type { UiContribution } from "@madarch/contract-ui";
import { workspaceLoaderScript } from "./workspace-loader.ts";
import { localizationAssetPath } from "@madarch/contract-localization";
import { t } from "./messages.ts";
import { PLATFORM_IMPORT_MAP } from "./platform.ts";

const importMapJson = JSON.stringify({ imports: PLATFORM_IMPORT_MAP });

export const importMapHash = new Bun.CryptoHasher("sha256").update(importMapJson).digest("base64");

export const shell = (localized = false, title = t("title"), ownerSession = false) => `
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${ownerSession ? '<meta name="madarch-owner-session" content="required" />' : ""}
    <title>${title}</title>
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/web.css" />
    <script type="importmap">${importMapJson}</script>
    ${localized ? `<script type="module" src="${localizationAssetPath}"></script>` : ""}
    <script type="module" src="/workspace.js"></script>
  </head>
  <body>
    <div id="app"></div>
  </body>
</html>
`;

// Use the full build identity, not the abbreviated SHA displayed in the UI.
export function workspaceBuild(raw: string | undefined): string | undefined {
  const sha = raw?.trim();
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.toLowerCase() : undefined;
}

export function workspaceReloadModule(headers: Readonly<Record<string, string>>): Response {
  return new Response("location.reload(); export default () => null;", {
    headers: { ...headers, "cache-control": "no-store", "content-type": "text/javascript; charset=utf-8" },
  });
}

export async function workspaceModule(
  load: () => Promise<readonly UiContribution[]>,
  host: { readonly rootComponentId?: string; readonly buildSha?: string },
  hasLocalization: () => boolean,
  headers: Readonly<Record<string, string>>,
  search = "",
): Promise<Response> {
  const js = { headers: { ...headers, "content-type": "text/javascript; charset=utf-8" } };
  if (`/workspace.js${search}` === UI_HOST_RELOAD_MODULE) return workspaceReloadModule(headers);
  let source: string;
  try {
    source = workspaceLoaderScript(await load(), host.rootComponentId, hasLocalization(), host.buildSha);
  } catch (err: unknown) {
    const diagnostic = err instanceof Error ? err.message : "UI registry error";
    source = `import { boot } from "/web.js";\nboot([], null, ${JSON.stringify(diagnostic)});\n`;
  }
  return new Response(source, js);
}
