const err = (name, from, to) => ({ name, severity: "error", from, to });
const K = "^packages/kernel/src/";
const E = "\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$";
const API = "packages/plugin-api/src/index\\.ts$";
const APP = "^apps/madarch/";
const NM = "(?:^|.*/)node_modules/";
const NC = "packages/contracts/network/src/index\\.ts$";
const own = (p) => `${p}/(?!node_modules/)`;
const dag = (n, s, ok) => err(n, { path: `${K}${s}${E}` }, { path: K, ...(ok ? { pathNot: `${K}${ok}${E}` } : {}) });
const b = (n, from, ok) => err(n, { path: from }, { pathNot: ok });
const C = "packages/contracts/";
const fillAgentOp = `${C}operations/src/index\\.ts$`;
const UI = `${C}(ui|i18n)/src/index\\.ts$`;
const noDep = (n, allow, dep) =>
  err(n, { path: "^(packages|plugins|apps)/", pathNot: allow }, { path: `${NM}${dep}($|/)` });
const uiOwn = (n, d) =>
  b(`ui-${n}-boundary`, `^plugins/ui/${n}/`, `^(${own(`plugins/ui/${n}`)}|${UI}|${NM}(react|${d})($|/))`);
const contractBoundary = (name, pkg, contracts, extra = "") =>
  b(name, `^${pkg}/`, `^(${own(pkg)}|${API}|packages/contracts/${contracts}/src/index\\.ts$${extra})`);
const platformOperations = (name, builtins) =>
  contractBoundary(`plugin-${name}-boundary`, `plugins/platform/${name}`, "operations", builtins);
const sdk = (n, p = `plugins/platform/${n}`) => [
  b(`plugin-${n}-boundary`, `^${p}/`, `^(${own(p)}|${API})`),
  err(`plugin-${n}-sdk-type-only`, { path: `^${p}/` }, { path: `^${API}`, dependencyTypesNot: ["type-only"] }),
];
const netRule = (n, p, bi) =>
  b(`plugin-${n}-boundary`, `^plugins/${p}/`, `^(${own(`plugins/${p}`)}|${API}|${NC}|(?:node:)?${bi}$)`);
module.exports = {
  forbidden: [
    err("no-circular", {}, { circular: true }),
    err("not-to-unresolvable", {}, { couldNotResolve: true }),
    err(
      "no-relative-cross-package",
      { path: "^(packages/contracts/[^/]+|packages/[^/]+|plugins/[^/]+/[^/]+|apps/[^/]+)/" },
      { pathNot: "^$1/", dependencyTypes: ["local"], dependencyTypesNot: ["aliased"] },
    ),
    b("plugin-api-isolated", "^packages/plugin-api/", `^${own("packages/plugin-api")}`),
    b(
      "contracts-only-plugin-api",
      "^packages/contracts/((?!ui/|fill/)[^/]+)/",
      `^(${own("packages/contracts/$1")}|${API})`,
    ),
    contractBoundary("fill-contract-boundary", "packages/contracts/fill", "source"),
    contractBoundary("ui-contract-boundary", "packages/contracts/ui", "operations"),
    b(
      "kernel-only-plugin-api-or-cordis",
      "^packages/kernel/",
      `^(${own("packages/kernel")}|${API}|${NM}@deepseek-ai/cordis($|/)|(?:node:)?async_hooks$)`,
    ),
    err("cordis-only-in-composition", { pathNot: `${K}composition${E}` }, { path: `${NM}@deepseek-ai/cordis($|/)` }),
    err("async-hooks-only-in-tracing", { pathNot: `${K}tracing${E}` }, { path: "^(?:node:)?async_hooks$" }),
    dag("kernel-dag-bootstrap", "bootstrap", "(supervisor|activation|lifecycle|health|observability|tracing)"),
    dag("kernel-dag-leaves", "(capabilities|health|observability)"),
    dag("kernel-dag-tracing", "tracing", "observability"),
    dag("kernel-dag-composition", "composition", "(capabilities|observability|tracing)"),
    dag("kernel-dag-lifecycle", "lifecycle", "(composition|capabilities|observability|tracing)"),
    dag("kernel-dag-supervisor", "supervisor", "(lifecycle|health|observability)"),
    dag("kernel-dag-activation", "activation", "(lifecycle|health|observability|tracing)"),
    b(
      "graph-query-boundary",
      "^packages/graph-query/",
      `^(${own("packages/graph-query")}|packages/contracts/(graph|operations|i18n)/src/index\\.ts$|${NM}zod($|/))`,
    ),
    err("plugins-isolated", { path: "^plugins/([^/]+/[^/]+)/" }, { path: "^(packages/kernel/|apps/|plugins/(?!$1/))" }),
    contractBoundary("plugin-postgres-boundary", "plugins/storage/postgres", "storage", `|${NM}pg($|/)`),
    contractBoundary("plugin-graph-storage-boundary", "plugins/storage/graph", "(storage|graph)"),
    contractBoundary("plugin-graph-memory-boundary", "plugins/storage/graph-memory", "graph"),
    contractBoundary("plugin-graph-boundary", "plugins/data/graph", "graph"),
    b(
      "plugin-graph-operations-boundary",
      "^plugins/data/graph-operations/",
      `^(${own("plugins/data/graph-operations")}|${API}|packages/contracts/(graph|operations|i18n)/src/index\\.ts$|packages/graph-query/src/index\\.ts$|${NM}zod($|/))`,
    ),
    ...sdk("telemetry"),
    ...sdk("translation"),
    netRule("network", "platform/network", "(dns|http|https|net)"),
    netRule("webhooks", "interface/webhooks", "crypto"),
    contractBoundary(
      "fill-sandbox-boundary",
      "plugins/platform/fill-sandbox",
      "(fill|source)",
      "|(?:node:)?(path|child_process)$",
    ),
    platformOperations("operations"),
    platformOperations("workspace", "|(?:node:)?(fs|path)$"),
    platformOperations("marketplace", "|(?:node:)?(fs|path|url)$"),
    contractBoundary(
      "plugin-source-git-boundary",
      "plugins/source/git",
      "source",
      "|(?:node:)?(child_process|crypto|path)$",
    ),
    contractBoundary(
      "plugin-source-worktree-boundary",
      "plugins/source/worktree",
      "source",
      "|(?:node:)?(fs|crypto|path)$",
    ),
    contractBoundary("source-excerpt-boundary", "plugins/platform/source-excerpt", "(operations|source)"),
    contractBoundary("plugin-fill-boundary", "plugins/platform/fill", "(fill|operations|source)"),
    b(
      "plugin-fill-extractor-boundary",
      "^plugins/fill/([^/]+)/",
      `^(${own("plugins/fill/$1")}|${API}|packages/contracts/(fill|source)/src/index\\.ts$|(?:node:)?crypto$|${fillAgentOp})`,
    ),
    err(
      "fill-digest-modules-only",
      { path: "^plugins/fill/", pathNot: "^plugins/fill/(repo/src/git|db-schema/src/files)\\.ts$" },
      { path: "^(?:node:)?crypto$" },
    ),
    err("fill-operations-agent-only", { path: "^plugins/fill/(?!agent/)" }, { path: fillAgentOp }),
    b(
      "plugin-cli-boundary",
      "^plugins/interface/cli/",
      `^(${own("plugins/interface/cli")}|${API}|${fillAgentOp}|${NM}commander($|/))`,
    ),
    b(
      "plugin-entity-boundary",
      "^plugins/entity/([^/]+)/",
      `^(${own("plugins/entity/$1")}|${API}|packages/entity-runtime/src/index\\.ts$|packages/contracts/(graph|operations|i18n)/src/index\\.ts$)`,
    ),
    contractBoundary("plugin-mcp-boundary", "plugins/interface/mcp", "operations"),
    b(
      "plugin-preset-boundary",
      "^plugins/preset/([^/]+)/",
      `^(${own("plugins/preset/$1")}|${API}|packages/contracts/(graph|operations|i18n)/src/index\\.ts$)`,
    ),
    b(
      "web-boundary",
      "^plugins/interface/web/",
      `^(${own("plugins/interface/web")}|${API}|packages/contracts/(operations|ui|i18n)/src/index\\.ts$|${NM}(react|react-dom|tailwindcss)($|/)|(?:node:)?(fs|path)$)`,
    ),
    b(
      "ui-view-boundary",
      "^plugins/(view/[^/]+|nav/[^/]+|ui/(?!(?:icon|sheet|dialog|choice-menu)/)[^/]+)/",
      `^(${own("plugins/$1")}|packages/contracts/(ui|i18n)/src/index\\.ts$|${NM}react($|/))`,
    ),
    uiOwn("icon", "lucide-react"),
    uiOwn("sheet", "@radix-ui/react-dialog"),
    uiOwn("dialog", "@radix-ui/react-dialog"),
    uiOwn("choice-menu", "@radix-ui/react-dropdown-menu"),
    b(
      "ui-markdown-boundary",
      "^plugins/renderer/markdown/",
      `^(${own("plugins/renderer/markdown")}|${UI}|${NM}(dompurify|marked)($|/))`,
    ),
    b(
      "ui-mermaid-boundary",
      "^plugins/renderer/mermaid/",
      `^(${own("plugins/renderer/mermaid")}|${API}|packages/contracts/(renderer|ui)/src/index\\.ts$|${NM}(@happy-dom/global-registrator|dompurify|mermaid)($|/))`,
    ),
    contractBoundary("plugin-likec4-boundary", "plugins/renderer/likec4", "renderer", `|${NM}likec4($|/)`),
    b(
      "plugin-archify-boundary",
      "^plugins/renderer/archify/",
      `^(${own("plugins/renderer/archify")}|${API}|packages/contracts/renderer/src/index\\.ts$|(?:node:)?(fs|path|os|child_process|url)$)`,
    ),
    contractBoundary("plugin-renderer-registry-boundary", "plugins/renderer/registry", "renderer"),
    err("app-fs-telemetry-only", { path: APP, pathNot: `${APP}src/telemetry\\.ts$` }, { path: "^(?:node:)?fs$" }),
    b(
      "apps-madarch-boundary",
      "^apps/madarch/",
      `^(${own("apps/madarch")}|packages/kernel/src/bootstrap\\.ts$|${API}|packages/contracts/(renderer|source|fill)/src/index\\.ts$|plugins/(source/(git|worktree)|storage/(postgres|graph|graph-memory)|data/graph|data/graph-operations|platform/(i18n|source-excerpt|operations|workspace|marketplace|fill|fill-sandbox|telemetry|translation|network)|fill/(repo|markdown|db-schema|agent)|interface/(cli|web|mcp|webhooks)|nav/sidebar|ui/(language-switcher|button|badge|input|textarea|form|choice-menu|alert|page-header|icon|sheet|shell|space-switcher|search|tabs|provenance-badge|theme-default|table|card|filter-bar|master-detail|charts|reading-content|breadcrumb|file-card|log-viewer|page-tabs|disclosure|dialog|skeleton|definition-list|evidence-panel|statement-link|diagram-frame|sequence-view)|view/(home|collection|object-page|relations|onboarding|runs|logs|sources)|renderer/(markdown|mermaid|likec4|archify|registry)|entity/(task|statement|requirement|use-case|milestone|adr|open-question|rule|diagram|component|service|repository|directory|file|module|symbol|database|table|glossary-term|person|document|environment|deployment|host)|preset/(dev-workspace|product-management))/src/index\\.ts$|(?:node:)?(child_process|os|path|fs)$)`,
    ),
    noDep("no-storage-deps-pg", "^plugins/storage/postgres/", "pg"),
    err(
      "no-storage-deps-other",
      { path: "^(packages|plugins|apps)/" },
      { path: `${NM}(postgres|better-sqlite3|sqlite|typegraph|@nicia-ai/typegraph)($|/)` },
    ),
    err("no-storage-deps-drizzle", { path: "^(packages|plugins|apps)/" }, { path: `${NM}drizzle-orm($|/)` }),
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(node_modules/|\\.git/|vendor/)" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types"] },
  },
};
