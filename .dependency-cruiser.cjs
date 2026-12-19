const err = (name, from, to) => ({ name, severity: "error", from, to });
const K = "^packages/kernel/src/";
const E = "\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$";
const API = "packages/plugin-api/src/index\\.ts$";
const NM = "(?:^|/)node_modules/";
const dag = (n, src, ok) =>
  err(n, { path: `${K}${src}${E}` }, { path: K, ...(ok ? { pathNot: `${K}${ok}${E}` } : {}) });
const b = (n, from, ok) => err(n, { path: from }, { pathNot: ok });
const noDep = (n, allow, dep) =>
  err(n, { path: "^(packages|plugins|apps)/", pathNot: allow }, { path: `${NM}${dep}($|/)` });

module.exports = {
  forbidden: [
    err("no-circular", {}, { circular: true }),
    err("not-to-unresolvable", {}, { couldNotResolve: true }),
    err("plugin-api-isolated", { path: "^packages/plugin-api/" }, { pathNot: "^packages/plugin-api/" }),
    err(
      "contracts-only-plugin-api",
      { path: "^packages/contracts/([^/]+)/" },
      { pathNot: `^(packages/contracts/$1/|${API})` },
    ),
    err(
      "kernel-only-plugin-api-or-cordis",
      { path: "^packages/kernel/" },
      { pathNot: `^(packages/kernel/|${API}|${NM}@deepseek-ai/cordis($|/))` },
    ),
    err("cordis-only-in-composition", { pathNot: `${K}composition${E}` }, { path: `${NM}@deepseek-ai/cordis($|/)` }),
    dag("kernel-dag-bootstrap", "bootstrap", "(supervisor|activation|lifecycle|health|observability)"),
    dag("kernel-dag-leaves", "(capabilities|health|observability)"),
    dag("kernel-dag-composition", "composition", "capabilities"),
    dag("kernel-dag-lifecycle", "lifecycle", "(composition|capabilities|observability)"),
    dag("kernel-dag-supervisor-activation", "(supervisor|activation)", "(lifecycle|health|observability)"),
    err("plugins-isolated", { path: "^plugins/([^/]+)/" }, { path: "^(packages/kernel/|apps/|plugins/(?!$1/))" }),
    b(
      "plugin-postgres-boundary",
      "^plugins/postgres/",
      `^(plugins/postgres/|${API}|packages/contracts/storage/src/index\\.ts$|${NM}(pg|drizzle-orm)($|/))`,
    ),
    b(
      "plugin-typegraph-boundary",
      "^plugins/typegraph/",
      `^(plugins/typegraph/|${API}|packages/contracts/(storage|graph)/src/index\\.ts$|${NM}(@nicia-ai/typegraph|drizzle-orm|zod)($|/))`,
    ),
    b(
      "plugin-operations-boundary",
      "^plugins/operations/",
      `^(plugins/operations/|${API}|packages/contracts/(graph|operations)/src/index\\.ts$|${NM}zod($|/))`,
    ),
    b(
      "apps-madarch-boundary",
      "^apps/madarch/",
      `^(apps/madarch/|packages/kernel/src/bootstrap\\.ts$|${API}|plugins/(postgres|typegraph|operations)/src/index\\.ts$)`,
    ),
    noDep("no-storage-deps-pg", "^plugins/postgres/", "(pg|postgres|better-sqlite3|sqlite)"),
    noDep("no-storage-deps-drizzle", "^plugins/(postgres|typegraph)/", "drizzle-orm"),
    noDep("no-storage-deps-typegraph", "^plugins/typegraph/", "(@nicia-ai/typegraph|typegraph)"),
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(node_modules/|\\.git/)" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types"] },
  },
};
