const { storageRules } = module.require("./gates/storage-dependencies.cjs");
const err = (name, from, to) => ({ name, severity: "error", from, to });
const [K, E] = ["^packages/kernel/src/", "\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$"];
const [API, APP] = ["packages/plugin-api/src/index\\.ts$", "^apps/madarch/"];
const NM = "(?:^|.*/)node_modules/";
const own = (p) => `${p}/(?!node_modules/)`;
const dag = (s, ok) => {
  const p = s === "leaves" ? "(capabilities|effects|health|observability)" : s;
  return err(`kernel-dag-${s}`, { path: `${K}${p}${E}` }, { path: K, ...(ok ? { pathNot: `${K}${ok}${E}` } : {}) });
};
const b = (n, from, ok) => err(n, { path: from }, { pathNot: ok });
const pb = (n, dir, extra = "") => b(n, `^${dir}/`, `^(${own(dir)}${extra ? `|${extra}` : ""})`);
const C = (p) => `packages/contracts/${p}/src/index\\.ts$`;
const P = (n) => `packages/${n}/src/index\\.ts$`;
const to = (n, d, t) => err(n, { path: `^${d}/` }, { path: `^${t}`, dependencyTypesNot: ["type-only"] });
const [OP, AI, GR, RN, UI, NC] = [C("operations"), C("ai"), C("graph"), C("renderer"), C("(ui|i18n)"), C("network")];
const noDep = (n, allow, dep) =>
  err(n, { path: "^(packages|plugins|apps)/", pathNot: allow }, { path: `${NM}${dep}($|/)` });
const appBuiltin = (n, owner, bi) =>
  err(n, { path: APP, pathNot: `${APP}src/${owner}\\.ts$` }, { path: `^(?:node:)?${bi}$` });
const netRule = (n, p, bi) => pb(`plugin-${n}-boundary`, `plugins/${p}`, `${API}|${NC}|${OP}|(?:node:)?${bi}$`);
const DAGS =
  "bootstrap:(supervisor|activation|lifecycle|health|observability|tracing),supervisor:(lifecycle|health|observability),activation:(lifecycle|health|observability|tracing),lifecycle:(composition|capabilities|observability|tracing),composition:(capabilities|effects|observability|tracing),tracing:observability,leaves:"
    .split(",")
    .map((r) => r.split(":"));
const CONTRACTS = [
  ..."audit,event-log,storage,auth,queue,automation,graph,operations,operation-receipt,renderer,ai,network,source,marketplace,workspace-state,marketplace-files,object"
    .split(",")
    .map((n) => (n === "storage" ? [n, C("event-log")] : [n])),
  ["ui", `${OP}|${C("(object|workspace-state)")}`],
  ["mcp", OP],
  ["fill", C("source")],
  ["i18n", UI],
  ["localization", C("i18n")],
];
const UI_OWN =
  "icon:lucide-react,sheet:@radix-ui/react-dialog,dialog:@radix-ui/react-dialog,choice-menu:@radix-ui/react-dropdown-menu,dropdown-menu:@radix-ui/react-dropdown-menu,tooltip:@radix-ui/react-tooltip,checkbox:@radix-ui/react-checkbox,radio-group:@radix-ui/react-radio-group,toggle:@radix-ui/react-toggle,segmented-choice:@radix-ui/react-toggle-group,date-time-panel:react-day-picker,inline-content:marked"
    .split(",")
    .map((r) => r.split(":"));
const APP_OK = [
  own("apps/madarch"),
  "packages/kernel/src/bootstrap\\.ts$",
  API,
  C(
    "(audit|renderer|ai|source|fill|operation-receipt|automation|operations|marketplace|localization|auth|event-log|graph|mcp|network|queue|storage)",
  ),
  "plugins/(auth/local|source/(git|worktree)|storage/(auth|postgres|graph|graph-memory|ai|operation-receipts|automation|workspace|marketplace)|data/graph|data/graph-operations|platform/(contract-validator|i18n|source-excerpt|operations|workspace|marketplace|fill|telemetry|translation|ai|network|automation-operations|automation|events)|queue/pg-boss|ai/acp|fill/(repo|markdown|db-schema|agent)|interface/(cli|web|mcp|webhooks)|nav/sidebar|ui/(language-switcher|button|badge|input|textarea|form|choice-menu|copy-key|action-binding|criteria-list|field-heading|record-header|record-summary|record-trail|collection-tools|entity-row|collection-entry|collection-actions|collection-message|record-picker|collection-page|entity-page|entity-workspace|type-definition|schema-view|type-catalog|dropdown-menu|tooltip|alert|page-header|icon|sheet|shell|space-switcher|reader-role-switcher|search|tabs|provenance-badge|theme-default|table|card|filter-bar|master-detail|charts|reading-content|breadcrumb|file-card|log-viewer|disclosure|dialog|skeleton|definition-list|evidence-panel|statement-link|diagram-frame|sequence-view|view-selector|view-tools|view-inspector|component-inspector|view-options|collection-view|dependency-view|relations|plugin-directory|plugin-switch|workspace-navigation|checkbox|choice-card|date-time-field|date-time-panel|radio-group|segmented-bar|segmented-choice|toggle|view-description|confirmation-panel|offline-action|page-loading|navigation|stack|text|typography|inline-content|metadata-line|syntax-token|technical-text|code-frame)|page/(object|home|onboarding|logs|sources|automations|catalog|settings)|renderer/(markdown|mermaid|likec4|archify|charts|registry)|entity/(task|data-collection|data-query|saved-view|block|statement|requirement|use-case|milestone|adr|open-question|rule|rule-check|diagram|component|service|repository|directory|file|module|symbol|database|table|glossary-term|person|document|environment|deployment|host|software-system|crosscutting-concept|domain|bounded-context|contract|api-operation|state-machine|state|transition|state-event|runtime-scenario|scenario-step|external-system|technology|acceptance-criterion|commit|test-case|test-result|defect|release|ci-workflow|ci-job|incident|known-issue)|preset/(dev-workspace|product-management))/src/index\\.ts$|packages/contracts/(workspace-state|marketplace-files)/src/index\\.ts$|plugins/(auth/local|source/(git|worktree)|storage/(auth|postgres|graph|graph-memory|ai|operation-receipts|automation|workspace|marketplace)|data/graph|data/graph-operations|platform/(contract-validator|i18n|source-excerpt|operations|workspace|marketplace|fill|telemetry|translation|ai|network|automation-operations|automation|events)|queue/pg-boss|ai/acp|fill/(repo|markdown|db-schema|agent)|interface/(cli|web|mcp|webhooks)|nav/sidebar|ui/(language-switcher|button|badge|input|textarea|form|choice-menu|copy-key|action-binding|criteria-list|field-heading|record-header|record-summary|record-trail|dropdown-menu|tooltip|alert|page-header|icon|sheet|shell|space-switcher|reader-role-switcher|search|tabs|provenance-badge|theme-default|table|card|filter-bar|master-detail|charts|reading-content|breadcrumb|file-card|log-viewer|disclosure|dialog|skeleton|definition-list|evidence-panel|statement-link|diagram-frame|sequence-view|view-selector|view-tools|view-inspector|component-inspector|view-options|collection-view|dependency-view|relations|plugin-directory|plugin-switch|workspace-navigation|checkbox|choice-card|date-time-field|date-time-panel|radio-group|segmented-bar|segmented-choice|toggle|view-description|confirmation-panel|offline-action|page-loading|navigation|stack|text|typography|inline-content|metadata-line|syntax-token|technical-text|code-frame|progress-summary|progress-breakdown|stage-item|stage-list|work-view|work-collection|event-feed|record-inspector|detail-inspector|workspace-settings|automation-workspace|collection-tools|entity-row|collection-entry|collection-actions|collection-message|record-picker|reading-route|reading-page|reading-workspace|collection-projection)|page/(object|home|onboarding|logs|sources|automations|catalog|settings)|renderer/(markdown|mermaid|likec4|archify|charts|registry)|entity/(task|data-collection|data-query|saved-view|block|statement|requirement|use-case|milestone|adr|open-question|rule|rule-check|diagram|component|service|repository|directory|file|module|symbol|database|table|glossary-term|person|document|environment|deployment|host|software-system|crosscutting-concept|domain|bounded-context|contract|api-operation|state-machine|state|transition|state-event|runtime-scenario|scenario-step|external-system|technology|acceptance-criterion|commit|test-case|test-result|defect|release|ci-workflow|ci-job|incident|known-issue)|preset/(dev-workspace|product-management))/src/index\\.ts$"
  "(?:node:)?(child_process|os|path|fs)$",
].join("|");
const PLUGINS = [
  `plugin-charts-renderer-boundary|plugins/renderer/charts|${API}|${C("ui")}|${NM}(d3-hierarchy|d3-shape)($|/)`,
  `plugin-auth-local-boundary|plugins/auth/local|${API}|${C("(auth|operations)")}|(?:node:)?crypto$`,
  `plugin-auth-storage-boundary|plugins/storage/auth|${API}|${C("(auth|storage)")}`,
  `plugin-postgres-boundary|plugins/storage/postgres|${API}|${C("(storage|event-log)")}|${NM}pg($|/)`,
  `plugin-graph-storage-boundary|plugins/storage/graph|${API}|${C("(storage|graph|queue)")}`,
  `plugin-graph-memory-boundary|plugins/storage/graph-memory|${API}|${GR}`,
  `plugin-ai-storage-boundary|plugins/storage/ai|${API}|${C("(storage|ai)")}`,
  `plugin-operation-receipts-boundary|plugins/storage/operation-receipts|${API}|${C("(event-log|operation-receipt)")}`,
  `plugin-ai-platform-boundary|plugins/platform/ai|${API}|${AI}|${P("ai-run-support")}`,
  `plugin-ai-driver-boundary|plugins/ai/acp|${API}|${AI}|${P("ai-run-support")}|${NM}(@agentclientprotocol/sdk|@modelcontextprotocol/server)($|/)|(?:node:)?(child_process|stream)$`,
  `plugin-graph-boundary|plugins/data/graph|${API}|${GR}|${NM}fractional-indexing/src/index\\.js$`,
  `plugin-graph-operations-boundary|plugins/data/graph-operations|${API}|${C("(graph|operations|i18n)")}|${P("graph-query")}|${NM}zod($|/)`,
  `plugin-translation-boundary|plugins/platform/translation|${API}|${AI}`,
  `plugin-operations-boundary|plugins/platform/operations|${API}|${OP}|${C("operation-receipt")}|${P("operation-spec")}|${P("operation-scope")}`,
  `plugin-pg-boss-boundary|plugins/queue/pg-boss|${API}|${C("(queue|storage)")}|${NM}pg-boss($|/)`,
  `automation-operations-boundary|plugins/platform/automation-operations|${API}|${OP}|${C("automation")}|${NM}cron-parser($|/)`,
  `automation-runtime-boundary|plugins/platform/automation|${API}|${C("(automation|queue|operations)")}|${NM}cron-parser($|/)`,
  `automation-storage-boundary|plugins/storage/automation|${API}|${C("(automation|storage|queue)")}`,
  `plugin-events-boundary|plugins/platform/events|${API}|${C("queue")}`,
  `plugin-i18n-boundary|plugins/platform/i18n|${API}|${C("(i18n|localization)")}|${NM}i18next($|/)`,
  `plugin-source-git-boundary|plugins/source/git|${API}|${C("source")}|(?:node:)?(child_process|crypto|path|fs/promises)$`,
  `plugin-source-worktree-boundary|plugins/source/worktree|${API}|${C("source")}|(?:node:)?(fs|crypto|path)$`,
  `source-excerpt-boundary|plugins/platform/source-excerpt|${API}|${C("(operations|source)")}`,
  `plugin-fill-boundary|plugins/platform/fill|${API}|${C("(fill|operations|ai|source)")}|${P("fill-plan")}`,
  `plugin-workspace-storage-boundary|plugins/storage/workspace|${API}|${C("workspace-state")}|(?:node:)?(fs|path)$`,
  `plugin-marketplace-storage-boundary|plugins/storage/marketplace|${API}|${C("marketplace-files")}|(?:node:)?(fs|path|url)$`,
  `plugin-workspace-boundary|plugins/platform/workspace|${API}|${OP}|${C("(marketplace|workspace-state)")}`,
  `plugin-marketplace-boundary|plugins/platform/marketplace|${API}|${OP}|${C("(marketplace|marketplace-files|network)")}`,
  `plugin-cli-boundary|plugins/interface/cli|${API}|${OP}|${NM}commander($|/)`,
  `plugin-mcp-boundary|plugins/interface/mcp|${API}|${OP}|${C("mcp")}|${NM}@modelcontextprotocol/server($|/)`,
  `web-boundary|plugins/interface/web|${API}|${C("(operations|ui|i18n|localization|auth|mcp|workspace-state|queue)")}|${NM}(react|react-dom|tailwindcss)($|/)|(?:node:)?(fs|path)$`,
  `ui-markdown-boundary|plugins/renderer/markdown|${UI}|${NM}(dompurify|marked)($|/)`,
  `ui-mermaid-boundary|plugins/renderer/mermaid|${API}|${C("(renderer|ui)")}|${NM}(@happy-dom/global-registrator|dompurify|mermaid)($|/)`,
  `plugin-likec4-boundary|plugins/renderer/likec4|${API}|${RN}|${NM}likec4($|/)`,
  `plugin-archify-boundary|plugins/renderer/archify|${API}|${RN}|(?:node:)?(fs|path|os|child_process|url)$`,
  `plugin-renderer-registry-boundary|plugins/renderer/registry|${API}|${RN}`,
  `page-object-boundary|plugins/page/object|${UI}|${C("object")}|${NM}react($|/)`,
].map((row) => {
  const [n, d, ...x] = row.split("|");
  if (["plugins/platform/operations", "plugins/platform/automation", "plugins/storage/postgres"].includes(d))
    x.push(C("audit"));
  return pb(n, d, x.join("|"));
});
module.exports = {
  forbidden: [
    ...DAGS.map(([s, ok]) => dag(s, ok)),
    err("not-to-unresolvable", {}, { couldNotResolve: true }),
    err(
      "no-relative-cross-package",
      { path: "^(packages/contracts/[^/]+|packages/[^/]+|plugins/[^/]+/[^/]+|apps/[^/]+)/" },
      { pathNot: "^$1/", dependencyTypes: ["local"], dependencyTypesNot: ["aliased"] },
    ),
    err("no-circular", {}, { circular: true }),
    err(
      "no-cordis-outside-composition",
      { path: "^(packages|plugins|apps)/", pathNot: `${K}composition\\.ts$` },
      { path: "@deepseek-ai/cordis" },
    ),
    pb("plugin-api-self-contained", "packages/plugin-api"),
    err(
      "kernel-only-sdk-and-queue-contract",
      { path: K },
      {
        pathNot: `^(${own("packages/kernel")}|${API}|${C("queue")}|${NM}@deepseek-ai/cordis($|/)|(?:node:)?async_hooks$)`,
      },
    ),
    ...CONTRACTS.map(([n, x]) =>
      pb(
        `contract-${n}-boundary`,
        `packages/contracts/${n}`,
        [API, x, /^(event-log|queue|automation|graph|operations|operation-receipt)$/.test(n) ? C("audit") : undefined]
          .filter(Boolean)
          .join("|"),
      ),
    ),
    pb("entity-runtime-boundary", "packages/entity-runtime", `${API}|${GR}|${OP}|${C("i18n")}`),
    b("graph-query-boundary", "^packages/graph-query/", `^(${own("packages/graph-query")}|${GR}|${OP}|${API})`),
    pb("ai-run-support-boundary", "packages/ai-run-support", AI),
    pb("fill-plan-boundary", "packages/fill-plan", C("fill")),
    to("fill-plan-type-only", "packages/fill-plan", C("fill")),
    pb("operation-spec-boundary", "packages/operation-spec", OP),
    to("operation-spec-type-only", "packages/operation-spec", OP),
    pb("operation-scope-boundary", "packages/operation-scope", `${OP}|${C("(operation-receipt|audit)")}`),
    to("audit-type-only", "(?:packages|plugins|apps)", "packages/contracts/audit"),
    to("operation-scope-type-only", "packages/operation-scope", "packages/contracts/(operations|operation-receipt)"),
    err("plugins-isolated", { path: "^plugins/([^/]+/[^/]+)/" }, { path: "^(packages/kernel/|apps/|plugins/(?!$1/))" }),
    ...PLUGINS,
    err("single-ai-provider-surface", { path: "^plugins/ai/(?!acp/)" }, { path: "." }),
    pb("plugin-telemetry-boundary", "plugins/platform/telemetry", API),
    to("plugin-telemetry-sdk-type-only", "plugins/platform/telemetry", API),
    netRule("network", "platform/network", "(dns|http|https|net)"),
    pb(
      "plugin-webhooks-boundary",
      "plugins/interface/webhooks",
      `${API}|${NC}|${OP}|${C("(audit|event-log)")}|(?:node:)?crypto$`,
    ),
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
    b(
      "plugin-entity-boundary",
      "^plugins/entity/(?!(?:milestone|task|person)/)([^/]+)/",
      `^(${own("plugins/entity/$1")}|${API}|${P("entity-runtime")}|${C("(graph|operations|i18n|object)")})`,
    ),
    b(
      "plugin-entity-ui-owner-boundary",
      "^plugins/entity/(milestone|task|person)/",
      `^(${own("plugins/entity/$1")}|${API}|${P("entity-runtime")}|${C("(graph|operations|i18n|object|ui)")}|${NM}react($|/))`,
    ),
    b(
      "plugin-preset-boundary",
      "^plugins/preset/([^/]+)/",
      `^(${own("plugins/preset/$1")}|${API}|${C("(graph|operations|i18n)")})`,
    ),
    b(
      "ui-view-boundary",
      "^plugins/(page/(?!object/)[^/]+|nav/[^/]+|ui/(?!(?:icon|sheet|dialog|choice-menu|dropdown-menu|tooltip|checkbox|radio-group|toggle|segmented-choice|date-time-panel|inline-content)/)[^/]+)/",
      `^(${own("plugins/$1")}|${UI}|${C("audit")}|${NM}react($|/))`,
    ),
    ...UI_OWN.map(([n, d]) => pb(`ui-${n}-boundary`, `plugins/ui/${n}`, `${UI}|${NM}(react|${d})($|/)`)),
    appBuiltin("app-fs-telemetry-only", "(?:telemetry|cli-profile)", "fs"),
    appBuiltin("app-child-process-start-flow-only", "start-flow", "child_process"),
    b("apps-madarch-boundary", APP, `^(${APP_OK})`),
    ...storageRules(NM, noDep, err),
    noDep(
      "no-ai-sdk-outside-drivers",
      "^plugins/ai/acp/",
      "(openai|@anthropic-ai/sdk|@google/genai|@agentclientprotocol/sdk|@modelcontextprotocol/sdk)",
    ),
    noDep("no-mcp-sdk-outside-transports", "^plugins/(ai/acp|interface/mcp)/", "@modelcontextprotocol/server"),
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(node_modules/|\\.git/|vendor/)" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types"] },
  },
};
