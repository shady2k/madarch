const err = (name, from, to) => ({ name, severity: "error", from, to });
const K = "^packages/kernel/src/";
const E = "\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$";
const dag = (n, src, ok) =>
  err(n, { path: `${K}${src}${E}` }, { path: K, ...(ok ? { pathNot: `${K}${ok}${E}` } : {}) });

module.exports = {
  forbidden: [
    err("no-circular", {}, { circular: true }),
    err("not-to-unresolvable", {}, { couldNotResolve: true }),
    err("plugin-api-isolated", { path: "^packages/plugin-api/" }, { pathNot: "^packages/plugin-api/" }),
    err(
      "contracts-only-plugin-api",
      { path: "^packages/contracts/([^/]+)/" },
      { pathNot: "^(packages/contracts/$1/|packages/plugin-api/)" },
    ),
    err(
      "kernel-only-plugin-api-or-cordis",
      { path: "^packages/kernel/" },
      { pathNot: "^(packages/kernel/|packages/plugin-api/|node_modules/@deepseek-ai/cordis)" },
    ),
    err("cordis-only-in-composition", { pathNot: `${K}composition${E}` }, { path: "node_modules/@deepseek-ai/cordis" }),
    dag("kernel-dag-bootstrap", "bootstrap", "(supervisor|activation|lifecycle|health|observability)"),
    dag("kernel-dag-leaves", "(capabilities|health|observability)"),
    dag("kernel-dag-composition", "composition", "capabilities"),
    dag("kernel-dag-lifecycle", "lifecycle", "(composition|capabilities|observability)"),
    dag("kernel-dag-supervisor-activation", "(supervisor|activation)", "(lifecycle|health|observability)"),
    err("plugins-isolated", { path: "^plugins/([^/]+)/" }, { path: "^(packages/kernel/|apps/|plugins/(?!$1/))" }),
    err(
      "no-storage-deps",
      { path: "^(packages|plugins)/" },
      { path: "node_modules/(pg|postgres|better-sqlite3|sqlite|drizzle-orm|typegraph)" },
    ),
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(node_modules/|\\.git/)" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types"] },
  },
};
