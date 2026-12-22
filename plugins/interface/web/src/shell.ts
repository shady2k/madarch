import { localizationAssetPath } from "@madarch/contract-localization";
import { t } from "./messages.ts";
import { PLATFORM_IMPORT_MAP } from "./platform.ts";

const importMapJson = JSON.stringify({ imports: PLATFORM_IMPORT_MAP });

export const importMapHash = new Bun.CryptoHasher("sha256").update(importMapJson).digest("base64");

export const shell = (localized = false) => `
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${t("title")}</title>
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
