import { PLATFORM_IMPORT_MAP } from "./platform.ts";

const importMapJson = JSON.stringify({ imports: PLATFORM_IMPORT_MAP });

export const importMapHash = new Bun.CryptoHasher("sha256").update(importMapJson).digest("base64");

export const shell = `
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>madarch Workspace</title>
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/web.css" />
    <script type="importmap">${importMapJson}</script>
    <script type="module" src="/workspace.js"></script>
  </head>
  <body>
    <aside class="sidebar">
      <a class="brand" href="#">madarch</a>
      <nav aria-label="Workspace" id="navigation">
        <a href="#operations">Operations</a>
        <a href="#plugins">Plugins</a>
      </nav>
    </aside>
    <div class="workspace-body">
      <div id="tabs"></div>
      <main id="workspace" aria-live="polite"></main>
    </div>
  </body>
</html>
`;
