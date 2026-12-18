const err = (name, from, to) => ({ name, severity: "error", from, to });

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
    err(
      "cordis-only-in-composition",
      { pathNot: "^packages/kernel/src/composition\\.ts$" },
      { path: "node_modules/@deepseek-ai/cordis" },
    ),
    err(
      "kernel-dag-leaves",
      { path: "^packages/kernel/src/(capabilities|health|observability)\\.ts$" },
      { path: "^packages/kernel/src/" },
    ),
    err(
      "kernel-dag-composition",
      { path: "^packages/kernel/src/composition\\.ts$" },
      { path: "^packages/kernel/src/", pathNot: "^packages/kernel/src/capabilities\\.ts$" },
    ),
    err(
      "kernel-dag-lifecycle",
      { path: "^packages/kernel/src/lifecycle\\.ts$" },
      { path: "^packages/kernel/src/", pathNot: "^packages/kernel/src/(composition|capabilities|observability)\\.ts$" },
    ),
    err(
      "kernel-dag-supervisor-activation",
      { path: "^packages/kernel/src/(supervisor|activation)\\.ts$" },
      { path: "^packages/kernel/src/", pathNot: "^packages/kernel/src/(lifecycle|health|observability)\\.ts$" },
    ),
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
