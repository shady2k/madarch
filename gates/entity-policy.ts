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
