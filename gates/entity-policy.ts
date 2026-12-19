const waveOne = [
  "Module",
  "File",
  "Directory",
  "Symbol",
  "Table",
  "Database",
  "Repository",
  "Service",
  "Requirement",
  "UseCase",
  "Milestone",
  "GlossaryTerm",
  "Person",
  "Document",
  "Environment",
  "Deployment",
  "Host",
];

export function entityPluginSpecs(contracts: string, runtime: string) {
  const existing = ["Adr", "Component", "Diagram", "Task"].map((name) => {
    const prefix = name.toLowerCase();
    const symbols = `${prefix.toUpperCase()}_TYPE_RULE,${name}Entity,entity${name},createEntity${name}`;
    const dependencies = name === "Component" ? `${contracts},${runtime}` : contracts;
    return [`plugins/entity/${prefix}`, `@madarch/plugin-${prefix}`, symbols, dependencies] as const;
  });
  const declared = waveOne.map((name) => {
    const prefix = name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
    return [
      `plugins/entity/${prefix}`,
      `@madarch/plugin-${prefix}`,
      `entity${name},createEntity${name}`,
      runtime,
    ] as const;
  });
  return [...existing, ...declared];
}

export function startPluginSpecs(api: string, co: string, ui: string) {
  const ws = "createWorkspace,createWorkspaceStore,workspaceOperations";
  const mp = "createMarketplace,marketplaceOperations";
  return [
    ["plugins/platform/workspace", "@madarch/plugin-workspace", ws, `${api},${co}`],
    ["plugins/platform/marketplace", "@madarch/plugin-marketplace", mp, `${api},${co}`],
    ["plugins/view/onboarding", "@madarch/plugin-onboarding", "createOnboarding,onboardingUi", ui],
  ] as const;
}

export const NODE_BUILTIN_DIRS = new Set([
  "plugins/renderer/archify",
  "plugins/platform/workspace",
  "plugins/platform/marketplace",
  "apps/madarch",
]);

export const NODE_BUILTINS = new Set(["node:fs", "node:path", "node:os", "node:child_process", "node:url"]);
