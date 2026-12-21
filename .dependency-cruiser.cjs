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
const pb = (n, dir, extra = "") => b(n, `^${dir}/`, `^(${own(dir)}${extra ? `|${extra}` : ""})`);
const C = (p) => `packages/contracts/${p}/src/index\\.ts$`;
const OP = C("operations");
const AI = C("ai");
const GR = C("graph");
const RN = C("renderer");
const UI = C("(ui|i18n)");
const noDep = (n, allow, dep) =>
  err(n, { path: "^(packages|plugins|apps)/", pathNot: allow }, { path: `${NM}${dep}($|/)` });
const platOps = (name, bi) =>
  pb(`plugin-${name}-boundary`, `plugins/platform/${name}`, `${API}|${OP}${bi ? `|(?:node:)?${bi}$` : ""}`);
const uiOwn = (n, d) => pb(`ui-${n}-boundary`, `plugins/ui/${n}`, `${UI}|${NM}(react|${d})($|/)`);
const sdk = (n, p = `plugins/platform/${n}`) => [
  pb(`plugin-${n}-boundary`, p, API),
  err(`plugin-${n}-sdk-type-only`, { path: `^${p}/` }, { path: `^${API}`, dependencyTypesNot: ["type-only"] }),
];
const APP_OK = [
  own("apps/madarch"),
  "packages/kernel/src/bootstrap\\.ts$",
  API,
  C("(renderer|ai|source|fill|automation)"),
  "plugins/(source/(git|worktree)|storage/(postgres|graph|graph-memory|ai|automation)|data/graph|data/graph-operations|platform/(i18n|source-excerpt|operations|workspace|marketplace|fill|telemetry|translation|ai|network|automation-operations|automation-runtime)|queue/pg-boss|ai/openai-compatible|fill/(repo|markdown|db-schema|agent)|interface/(cli|web|mcp|webhooks)|nav/sidebar|ui/(language-switcher|button|badge|input|textarea|form|choice-menu|alert|page-header|icon|sheet|shell|space-switcher|search|tabs|provenance-badge|theme-default|table|card|filter-bar|master-detail|charts|reading-content|breadcrumb|file-card|log-viewer|disclosure|dialog|skeleton|definition-list|evidence-panel|statement-link|diagram-frame|sequence-view)|view/(home|collection|object-page|relations|onboarding|automations|logs|sources)|renderer/(markdown|mermaid|likec4|archify|registry)|entity/(task|statement|requirement|use-case|milestone|adr|open-question|rule|diagram|component|service|repository|directory|file|module|symbol|database|table|glossary-term|person|document|environment|deployment|host)|preset/(dev-workspace|product-management))/src/index\\.ts$",
  "(?:node:)?(child_process|os|path|fs)$",
].join("|");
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
    pb("plugin-api-isolated", "packages/plugin-api"),
    b(
      "contracts-only-plugin-api",
      "^packages/contracts/((?!ui/|fill/)[^/]+)/",
      `^(${own("packages/contracts/$1")}|${API})`,
    ),
    pb("fill-contract-boundary", "packages/contracts/fill", `${API}|${C("source")}`),
    pb("ui-contract-boundary", "packages/contracts/ui", `${API}|${OP}`),
    pb(
      "kernel-only-plugin-api-or-cordis",
      "packages/kernel",
      `${API}|${NM}@deepseek-ai/cordis($|/)|(?:node:)?async_hooks$`,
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
    pb("graph-query-boundary", "packages/graph-query", `${C("(graph|operations|i18n)")}|${NM}zod($|/)`),
    err("plugins-isolated", { path: "^plugins/([^/]+/[^/]+)/" }, { path: "^(packages/kernel/|apps/|plugins/(?!$1/))" }),
    pb("plugin-postgres-boundary", "plugins/storage/postgres", `${API}|${C("storage")}|${NM}pg($|/)`),
    pb("plugin-graph-storage-boundary", "plugins/storage/graph", `${API}|${C("(storage|graph)")}`),
    pb("plugin-graph-memory-boundary", "plugins/storage/graph-memory", `${API}|${GR}`),
    pb("plugin-ai-storage-boundary", "plugins/storage/ai", `${API}|${C("(storage|ai)")}`),
    pb(
      "automation-operations-boundary",
      "plugins/platform/automation-operations",
      `${API}|${OP}|${C("automation")}|${NM}cron-parser($|/)`,
    ),
    pb("automation-runtime-boundary", "plugins/platform/automation-runtime", `${API}|${C("(automation|queue)")}`),
    pb("automation-storage-boundary", "plugins/storage/automation", `${API}|${C("(automation|storage)")}`),
    pb("plugin-ai-platform-boundary", "plugins/platform/ai", `${API}|${AI}`),
    pb("plugin-ai-driver-boundary", "plugins/ai/openai-compatible", `${API}|${AI}|${NM}openai($|/)`),
    pb("plugin-graph-boundary", "plugins/data/graph", `${API}|${GR}`),
    pb(
      "plugin-graph-operations-boundary",
      "plugins/data/graph-operations",
      `${API}|${C("(graph|operations|i18n)")}|packages/graph-query/src/index\\.ts$|${NM}zod($|/)`,
    ),
    ...sdk("telemetry"),
    ...sdk("translation"),
    netRule("network", "platform/network", "(dns|http|https|net)"),
    netRule("webhooks", "interface/webhooks", "crypto"),
    platOps("operations"),
    platOps("workspace", "(fs|path)"),
    platOps("marketplace", "(fs|path|url)"),
    pb(
      "plugin-source-git-boundary",
      "plugins/source/git",
      `${API}|${C("source")}|(?:node:)?(child_process|crypto|path)$`,
    ),
    pb(
      "plugin-source-worktree-boundary",
      "plugins/source/worktree",
      `${API}|${C("source")}|(?:node:)?(fs|crypto|path)$`,
    ),
    pb("source-excerpt-boundary", "plugins/platform/source-excerpt", `${API}|${C("(operations|source)")}`),
    pb("plugin-fill-boundary", "plugins/platform/fill", `${API}|${C("(fill|operations|ai|source)")}`),
    b(
      "plugin-fill-extractor-boundary",
      "^plugins/fill/([^/]+)/",
      `^(${own("plugins/fill/$1")}|${API}|${C("(fill|source)")}|(?:node:)?crypto$)`,
    ),
    err(
      "fill-digest-modules-only",
      { path: "^plugins/fill/", pathNot: "^plugins/fill/(repo/src/git|db-schema/src/files)\\.ts$" },
      { path: "^(?:node:)?crypto$" },
    ),
    pb("plugin-cli-boundary", "plugins/interface/cli", `${API}|${OP}|${NM}commander($|/)`),
    b(
      "plugin-entity-boundary",
      "^plugins/entity/([^/]+)/",
      `^(${own("plugins/entity/$1")}|${API}|packages/entity-runtime/src/index\\.ts$|${C("(graph|operations|i18n)")})`,
    ),
    pb("plugin-mcp-boundary", "plugins/interface/mcp", `${API}|${OP}`),
    b(
      "plugin-preset-boundary",
      "^plugins/preset/([^/]+)/",
      `^(${own("plugins/preset/$1")}|${API}|${C("(graph|operations|i18n)")})`,
    ),
    pb(
      "web-boundary",
      "plugins/interface/web",
      `${API}|${C("(operations|ui|i18n)")}|${NM}(react|react-dom|tailwindcss)($|/)|(?:node:)?(fs|path)$`,
    ),
    b(
      "ui-view-boundary",
      "^plugins/(view/[^/]+|nav/[^/]+|ui/(?!(?:icon|sheet|dialog|choice-menu)/)[^/]+)/",
      `^(${own("plugins/$1")}|${UI}|${NM}react($|/))`,
    ),
    uiOwn("icon", "lucide-react"),
    uiOwn("sheet", "@radix-ui/react-dialog"),
    uiOwn("dialog", "@radix-ui/react-dialog"),
    uiOwn("choice-menu", "@radix-ui/react-dropdown-menu"),
    pb("ui-markdown-boundary", "plugins/renderer/markdown", `${UI}|${NM}(dompurify|marked)($|/)`),
    pb(
      "ui-mermaid-boundary",
      "plugins/renderer/mermaid",
      `${API}|${C("(renderer|ui)")}|${NM}(@happy-dom/global-registrator|dompurify|mermaid)($|/)`,
    ),
    pb("plugin-likec4-boundary", "plugins/renderer/likec4", `${API}|${RN}|${NM}likec4($|/)`),
    pb("plugin-archify-boundary", "plugins/renderer/archify", `${API}|${RN}|(?:node:)?(fs|path|os|child_process|url)$`),
    pb("plugin-renderer-registry-boundary", "plugins/renderer/registry", `${API}|${RN}`),
    err("app-fs-telemetry-only", { path: APP, pathNot: `${APP}src/telemetry\\.ts$` }, { path: "^(?:node:)?fs$" }),
    err(
      "app-child-process-start-flow-only",
      { path: APP, pathNot: `${APP}src/start-flow\\.ts$` },
      { path: "^(?:node:)?child_process$" },
    ),
    b("apps-madarch-boundary", APP, `^(${APP_OK})`),
    noDep("no-storage-deps-pg", "^plugins/storage/postgres/", "pg"),
    noDep(
      "no-ai-sdk-outside-drivers",
      "^plugins/ai/",
      "(openai|@anthropic-ai/sdk|@google/genai|@agentclientprotocol/sdk)",
    ),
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
