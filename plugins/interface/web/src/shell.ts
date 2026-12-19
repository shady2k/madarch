export const shell = `
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>madarch Workspace</title>
    <link rel="stylesheet" href="/web.css" />
    <script type="module" src="/web.js"></script>
  </head>
  <body>
    <aside class="sidebar">
      <a class="brand" href="#">madarch</a>
      <nav aria-label="Workspace" id="navigation"></nav>
    </aside>
    <main id="workspace" aria-live="polite"></main>
  </body>
</html>
`;
