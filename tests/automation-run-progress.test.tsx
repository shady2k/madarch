import assert from "node:assert/strict";
import { collectProgress } from "../plugins/page/automations/src/run-progress-log.ts";
import { expect, test } from "bun:test";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import type { UiDependencyViewProps } from "../packages/contracts/ui/src/index.ts";
import { RunProgress } from "../plugins/page/automations/src/run-progress.tsx";
import type { RunProgressSnapshot } from "../plugins/page/automations/src/run-progress-model.ts";
import { makeContext, repliesInvoke } from "./automations-workflow-harness.ts";

const context = makeContext([], repliesInvoke({}));
const plan = {
  title: "Populate workspace",
  sources: ["Source snapshot"],
  selectedTypes: ["Architecture"],
  nodes: [
    {
      id: "check-gap",
      title: "Check missing links",
      kind: "Architecture",
      unit: "Services",
      pluginId: "checker",
      pluginName: "Link checker",
      dependsOn: ["scan"],
      reason: "gap",
      status: "waiting",
      counters: {},
    },
  ],
} satisfies RunProgressSnapshot;

const running = {
  ...plan,
  run: {
    runId: "run-42",
    status: "running",
    ruleRevision: "r7",
    initiator: "Operator",
    trigger: "manual",
    queuedAt: "2026-12-24T20:00:00Z",
  },
  usage: [
    {
      provider: "Example provider",
      model: "Example model",
      inputTokens: 0,
      outputTokens: 4,
      cacheReadTokens: null,
      cacheWriteTokens: 0,
      totalTokens: 4,
    },
  ],
  logs: [{ id: "entry", at: "22:15", level: "info", source: "Link checker", message: "Input ready" }],
} satisfies RunProgressSnapshot;

const noop = () => undefined;

function renderProgress(props: Parameters<typeof RunProgress>[0]): string {
  return renderToStaticMarkup(
    <UiRuntimeContext.Provider value={props.context}>
      <RunProgress {...props} />
    </UiRuntimeContext.Provider>,
  );
}

test("shows the plan without completed-run actions or a fabricated run status", () => {
  const html = renderProgress({ context: context, snapshot: plan, runsHref: "#/runs", onStart: noop });
  expect(html).toContain("Check missing links");
  expect(html).toContain("Source snapshot");
  expect(html).toContain("All runs");
  expect(html).not.toContain("Run again");
  expect(html).not.toContain("Stop");
});

test("shows active metadata, all usage columns, missing and zero values, and expanded logs", () => {
  const html = renderProgress({ context: context, snapshot: running, runsHref: "#/runs", onStop: noop });
  for (const value of [
    "run-42",
    "Operator",
    "r7",
    "Source snapshot",
    "Stop",
    "Cache write",
    "No data",
    ">0<",
    "Input ready",
    "Copy log entry",
    "group-focus-within:opacity-100",
  ]) {
    expect(html).toContain(value);
  }
  expect(html).toContain("Queued at");
  expect(html).not.toContain("Started");
  expect(html).toContain(new Date(running.run.queuedAt).toLocaleString("en", { timeZone: "Europe/Moscow" }));
  expect(html).not.toContain("Token limit");
  expect(html).not.toContain("<details");
});

test("shows terminal counters, restart and configured budget", () => {
  const snapshot = {
    ...running,
    run: { ...running.run, status: "partial", error: "Dependency failed" },
    budget: { maxTokens: 500 },
    counters: { created: 2, updated: 1, deleted: 0, fresh: 4, skipped: 0, failed: 1 },
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context: context, snapshot: snapshot, runsHref: "#/runs", onRestart: noop });
  for (const value of ["Run again", "The run could not finish.", "500", "Created", "lg:grid-cols-5", "grid-cols-2"]) {
    expect(html).toContain(value);
  }
  expect(html).not.toContain(">Stop<");
});

test("passes unchanged dependency data to the registered UI Kit component", () => {
  const dependencyContext: typeof context = {
    ...context,
    hasReactComponent: (id) => id === "ui.dependency-view",
    component: (id) => {
      if (id !== "ui.dependency-view") return context.component(id);
      return (props) => {
        expect(props as UiDependencyViewProps).toEqual({ nodes: plan.nodes });
        return null;
      };
    },
  };
  renderProgress({ context: dependencyContext, snapshot: plan, runsHref: "#/runs" });
});

test("shows five queued counters before the plan and keeps an empty journal without token usage", () => {
  const snapshot = { ...plan, run: { ...running.run, status: "queued" } } satisfies RunProgressSnapshot;
  const html = renderProgress({ context, snapshot, runsHref: "#/runs", onStop: noop });
  expect(html.match(/data-variant="tile"/g)).toHaveLength(5);
  expect(html.indexOf("Created")).toBeLessThan(html.indexOf("Check missing links"));
  expect(html.indexOf("Check missing links")).toBeLessThan(html.indexOf("Run log"));
  expect(html).not.toContain("Token usage");
});

test("keeps opaque run IDs out of visible facts and explains missing permissions", () => {
  const uuid = "a6b09cef-97b1-4514-99f5-02d818ab7290";
  const error = "AI or required graph read permission unavailable (ai.use / graph.read)";
  const snapshot = {
    ...running,
    run: { ...running.run, runId: `run-${uuid}`, ruleRevision: uuid, status: "partial", error },
    nodes: plan.nodes.map((node) => ({
      ...node,
      title: `Agent gap fill · code.service · ${uuid}`,
      pluginName: "Agent gap fill",
      unit: uuid,
      summary: error,
      error,
    })),
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context, snapshot, runsHref: "#/runs" });
  expect(html).not.toContain(`>${uuid}<`);
  expect(html).not.toContain(`>run-${uuid}<`);
  expect(html).not.toContain(error);
  expect(html).not.toContain("code.service");
  expect(html).toContain("Fill missing data");
  expect(html).toContain("This step needs access to AI and to workspace data");
});

test("localizes plan node titles from entity operations and strips raw extractor labels and paths", () => {
  const uuid = "fc3d0953-1111-4222-8333-444455556666";
  const opContext: typeof context = {
    ...context,
    operations: [
      {
        name: "commit.list",
        owner: "entity.commit",
        entityKind: "code.commit",
        collection: {
          label: "Commits",
          space: "Code",
          columns: ["hash"],
          titleField: "hash",
          locales: { en: { label: "Commits", menu: "Commits" }, ru: { label: "Коммиты", menu: "Коммиты" } },
        },
        description: "List commits",
        inputSchema: { type: "object", additionalProperties: false, properties: {} },
      },
    ],
    hasReactComponent: (id) => id === "ui.dependency-view",
    component: (id) => {
      if (id !== "ui.dependency-view") return context.component(id);
      return (props) => {
        const view = props as UiDependencyViewProps;
        expect(view.nodes[0]?.title).toBe("Commits");
        expect(view.nodes[0]?.pluginName).toBe("");
        expect(view.nodes[0]?.kind).toBe("");
        expect(view.nodes[0]?.unit).toBe("");
        expect(view.nodes[0]?.summary).toBe("Nodes: 12, edges: 5");
        return null;
      };
    },
  };
  const snapshot = {
    ...plan,
    selectedTypes: ["code.commit"],
    sources: [`${uuid} · git-repo · main`],
    nodes: [
      {
        id: `repo:code.commit:${uuid}`,
        title: "Repository & Code Extractor · code.commit",
        kind: "code.commit",
        unit: uuid,
        pluginId: "repo",
        pluginName: "Repository & Code Extractor",
        dependsOn: [],
        reason: "selected",
        status: "done",
        counters: { created: 12 },
        summary: "12 nodes, 5 edges",
      },
    ],
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context: opContext, snapshot, runsHref: "#/runs" });
  expect(html).not.toContain(uuid);
  expect(html).not.toContain("Repository &amp; Code Extractor");
  expect(html).not.toContain("code.commit");
  expect(html).toContain("Commits");
});

test("localizes plan node titles and summaries in RU using collection.locales", () => {
  const previous = localization();
  const ruI18n: Localization = {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dictionaries, key, values) => {
      const template = dictionaries.ru?.[key] ?? dictionaries.en?.[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(values?.[k] ?? ""));
    },
  };
  installLocalization(ruI18n);
  try {
    const uuid = "fc3d0953-1111-4222-8333-444455556666";
    const opContext: typeof context = {
      ...context,
      operations: [
        {
          name: "commit.list",
          owner: "entity.commit",
          entityKind: "code.commit",
          collection: {
            label: "Commits",
            space: "Code",
            columns: ["hash"],
            titleField: "hash",
            locales: { en: { label: "Commits", menu: "Commits" }, ru: { label: "Коммиты", menu: "Коммиты" } },
          },
          description: "List commits",
          inputSchema: { type: "object", additionalProperties: false, properties: {} },
        },
      ],
      hasReactComponent: (id) => id === "ui.dependency-view",
      component: (id) => {
        if (id !== "ui.dependency-view") return context.component(id);
        return (props) => {
          const view = props as UiDependencyViewProps;
          expect(view.nodes[0]?.title).toBe("Коммиты");
          expect(view.nodes[0]?.summary).toBe("Записей: 12, связей: 5");
          expect(view.nodes[0]?.pluginName).toBe("");
          expect(view.nodes[0]?.kind).toBe("");
          expect(view.nodes[0]?.unit).toBe("");
          return null;
        };
      },
    };
    const snapshot = {
      ...plan,
      selectedTypes: ["code.commit"],
      sources: [`${uuid} · git-repo · main`],
      nodes: [
        {
          id: `repo:code.commit:${uuid}`,
          title: "Repository & Code Extractor · code.commit",
          kind: "code.commit",
          unit: uuid,
          pluginId: "repo",
          pluginName: "Repository & Code Extractor",
          dependsOn: [],
          reason: "selected",
          status: "done",
          counters: { created: 12 },
          summary: "12 nodes, 5 edges",
        },
      ],
    } satisfies RunProgressSnapshot;
    const html = renderProgress({ context: opContext, snapshot, runsHref: "#/runs" });
    expect(html).toContain("Коммиты");
    expect(html).not.toContain("Repository &amp; Code Extractor");
    expect(html).not.toContain("code.commit");
    expect(html).not.toContain(uuid);
  } finally {
    installLocalization(previous);
  }
});

test("uses safe fallback title for historical steps without catalog operations", () => {
  const uuid = "fc3d0953-aaaa-bbbb-cccc-444455556666";
  const snapshot = {
    ...plan,
    selectedTypes: ["code.commit"],
    sources: [`${uuid} · git-repo · main`],
    nodes: [
      {
        id: `repo:code.commit:${uuid}`,
        title: "Repository & Code Extractor · code.commit",
        kind: "code.commit",
        unit: uuid,
        pluginId: "repo",
        pluginName: "Repository & Code Extractor",
        dependsOn: [],
        reason: "selected",
        status: "done",
        counters: { created: 3 },
        summary: "3 nodes, 1 edges",
      },
    ],
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context, snapshot, runsHref: "#/runs" });
  expect(html).toContain("Data processing step");
  expect(html).not.toContain("Repository &amp; Code Extractor");
  expect(html).not.toContain("code.commit");
  expect(html).not.toContain(uuid);
});

const ruCounterI18n: Localization = {
  language: () => "ru",
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key, values) =>
    (dicts.ru?.[key] ?? dicts.en?.[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(values?.[k] ?? "")),
};
test("localizes step counter summaries in RU without leaving English labels", () => {
  const previous = localization();
  installLocalization(ruCounterI18n);
  try {
    const base = {
      kind: "code.repository",
      unit: "",
      pluginId: "repo",
      pluginName: "",
      dependsOn: [],
      status: "done" as const,
      counters: {},
    };
    const html = renderProgress({
      context,
      snapshot: {
        ...plan,
        nodes: [
          {
            ...base,
            id: "repo:code.repository",
            title: "Репозитории",
            reason: "selected",
            summary: "created 86, updated 12, deleted 2",
          },
          {
            ...base,
            id: "gap:adr",
            title: "Agent gap fill",
            pluginName: "Agent gap fill",
            reason: "gap",
            summary: "fresh: 4, skipped: 1, failed: 0",
          },
        ],
      },
      runsHref: "#/runs",
    });
    expect(html).toContain("Создано: 86, Изменено: 12, Удалено: 2");
    expect(html).toContain("Актуально: 4, Пропущено: 1, С ошибкой: 0");
    expect(html).not.toContain("created 86");
  } finally {
    installLocalization(previous);
  }
});

test("builds valid Mermaid flowchart from dependency nodes and renders via ui.diagram-frame", async () => {
  const { buildPlanMermaid } = await import("../plugins/page/automations/src/run-plan-diagram.ts");
  const nodes = [
    {
      id: "repo:files:uuid-1",
      title: "Files",
      kind: "code.file",
      unit: "",
      pluginId: "repo",
      pluginName: "Repo",
      dependsOn: [],
      reason: "selected" as const,
      status: "done" as const,
      counters: {},
      summary: "created 10",
    },
    {
      id: "gap:deps",
      title: 'Check "deps" <all>',
      kind: "code.module",
      unit: "",
      pluginId: "agent",
      pluginName: "Agent",
      dependsOn: ["repo:files:uuid-1"],
      reason: "gap" as const,
      status: "running" as const,
      counters: {},
    },
  ];
  const diagram = buildPlanMermaid(nodes, {
    status: {
      pending: "Pending",
      waiting: "Waiting",
      running: "Running",
      done: "Done",
      skipped: "Skipped",
      failed: "Failed",
    },
    reason: { selected: "selected", dependency: "dependency", gap: "gap", split: "split" },
  });
  expect(diagram).toContain("flowchart LR");
  expect(diagram).toContain('n0["Done · selected\nFiles\ncreated 10"]:::planDone');
  expect(diagram).toContain("n1[\"Running · gap\nCheck 'deps' ‹all›\"]:::planGap");
  expect(diagram).toContain("n0 -.-> n1");
  expect(diagram).not.toContain("uuid-1");

  let receivedFormat = "";
  let receivedSource = "";
  const diagramContext: typeof context = {
    ...context,
    hasReactComponent: (id) => id === "ui.diagram-frame" || id === "ui.dependency-view",
    component: (id) => {
      if (id !== "ui.diagram-frame") return context.component(id);
      return (props) => {
        const frame = props as { readonly format: string; readonly source: string };
        receivedFormat = frame.format;
        receivedSource = frame.source;
        return null;
      };
    },
  };
  const html = renderProgress({ context: diagramContext, snapshot: { ...plan, nodes }, runsHref: "#/runs" });
  expect(receivedFormat).toBe("mermaid");
  expect(receivedSource).toContain("flowchart LR");
  expect(html).toContain('data-testid="plan-view-diagram"');
  expect(html).toContain('data-testid="plan-view-list"');
});

test("applies semantic tones and + prefix on created counter card", () => {
  const snapshot = {
    ...running,
    run: { ...running.run, status: "partial" as const },
    counters: { created: 12, updated: 3, deleted: 1, fresh: 0, skipped: 2, failed: 1 },
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context, snapshot, runsHref: "#/runs", onRestart: noop });
  expect(html).toContain("+12");
  expect(html).toContain("text-[var(--facet-code)]");
  expect(html).toContain("text-[var(--facet-proc)]");
  expect(html).toContain("text-[var(--facet-risk)]");
  expect(html).toContain("gap-3");
});

test("localizes automation actor without leaking raw rule name as initiator", async () => {
  const { buildRunProgressSnapshot } = await import("../plugins/page/automations/src/run-progress-snapshot.ts");
  const snapshot = buildRunProgressSnapshot({
    run: {
      id: "run-123",
      status: "running",
      name: "Fill from sources",
      audit: { actor: { kind: "automation", name: "Fill from sources" }, via: "automation:manual" },
    },
    progress: [],
    b: {
      operations: {},
      runFields: {
        id: "id",
        status: "status",
        name: "name",
        ruleId: "ruleId",
        startedAt: "startedAt",
        finishedAt: "finishedAt",
      },
    },
    runId: "run-123",
  });
  expect(snapshot.run?.initiator).toBe("Manual automation run");
  expect(snapshot.run?.initiator).not.toContain("Fill from sources");
});

test("preserves full rule revision copy action and segmented choice view switch", () => {
  const fullRevision = "a3d2b412-1111-2222-3333-444455556666";
  const snapshot = {
    ...running,
    run: { ...running.run, ruleRevision: fullRevision },
  } satisfies RunProgressSnapshot;
  const html = renderProgress({ context, snapshot, runsHref: "#/runs", onStop: noop });
  expect(html).toContain("a3d2b412");
  expect(html).toContain(`title="${fullRevision}"`);
  expect(html).toContain('aria-label="Copy rule revision"');
});

test("the run journal localizes current and historical producer entries in both languages", () => {
  const previous = localization();
  try {
    const at = "2026-12-30T09:00:00Z";
    const started = {
      source: "code.repository",
      message: "Started Repository & Code Extractor · code.repository",
      code: "log-started",
      locales: { en: { title: "Processing started" }, ru: { title: "Обработка началась" } },
      sourceLocales: { en: { title: "Repository extractor" }, ru: { title: "Извлечение данных из репозитория" } },
    };
    const finished = { source: "doc.adr", message: "Finished Markdown & ADR Extractor · doc.adr: done" };
    for (const language of ["ru", "en"] as const) {
      installLocalization({
        ...ruCounterI18n,
        language: () => language,
        translate: (_namespace, dictionaries, key) => dictionaries[language]?.[key] ?? "",
      });
      const { logs } = collectProgress(
        [started, finished].map((entry) => ({ kind: "progress", at, value: { type: "log", entry } })),
        new Map([["doc.adr", { en: { title: "Markdown extractor" }, ru: { title: "Извлечение данных из Markdown" } }]]),
      );
      assert.deepEqual(
        logs.map(({ source, message }) => [source, message]),
        language === "ru"
          ? [
              ["Извлечение данных из репозитория", "Обработка началась"],
              ["Извлечение данных из Markdown", "Обработка завершена"],
            ]
          : [
              ["Repository extractor", "Processing started"],
              ["Markdown extractor", "Processing completed"],
            ],
      );
      assert.match(logs[1]?.detail ?? "", /doc\.adr/);
    }
  } finally {
    installLocalization(previous);
  }
});
