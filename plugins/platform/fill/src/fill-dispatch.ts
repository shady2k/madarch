import type * as O from "@madarch/contract-operations";

export const fillDispatch: O.OperationDispatch = {
  sourceSelection: { operation: "connections.list", page: "sources", path: ["source", "id"] },
  fields: [
    { path: ["source", "revision"], label: "source", type: "string" },
    {
      path: ["mode"],
      label: "mode",
      type: "choice",
      options: [
        { value: "deterministic", label: "deterministic" },
        { value: "agent", label: "agent" },
      ],
    },
    { path: ["kinds"], label: "kinds", type: "entity-kinds" },
  ],
  locales: {
    en: {
      source: "Git revision (optional)",
      "source-placeholder": "main",
      "source-hint": "Commit, tag, or branch to fill from; leave empty for the default branch.",
      mode: "Mode",
      deterministic: "Without AI (0 tokens)",
      agent: "With AI",
      kinds: "Entity types",
    },
    ru: {
      source: "Ревизия Git (необязательно)",
      "source-placeholder": "main",
      "source-hint": "Коммит, тег или ветка для заполнения; оставьте пустым для ветки по умолчанию.",
      mode: "Режим",
      deterministic: "Без ИИ (0 токенов)",
      agent: "С ИИ",
      kinds: "Типы сущностей",
    },
  },
};
