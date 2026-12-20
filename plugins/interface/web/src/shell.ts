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
    <div class="shell-backdrop" id="shell-backdrop" hidden></div>
    <aside class="sidebar" id="sidebar" aria-label="Sidebar">
      <div class="sidebar-head">
        <a class="brand" href="#">madarch</a>
        <button type="button" class="shell-nav-close" id="nav-close" aria-label="Close navigation">✕</button>
      </div>
      <nav aria-label="Workspace" id="navigation"></nav>
    </aside>
    <div class="workspace-body">
      <header class="shell-mobile-bar">
        <button
          type="button"
          class="shell-nav-toggle"
          id="nav-toggle"
          aria-label="Toggle navigation"
          aria-expanded="false"
          aria-controls="sidebar"
        >☰</button>
        <a class="shell-mobile-brand" href="#">madarch</a>
      </header>
      <main id="workspace" aria-live="polite"></main>
    </div>
  </body>
</html>
`;
