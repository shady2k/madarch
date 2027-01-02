import { expect, test } from "bun:test";
import { PLATFORM_PERMISSIONS } from "../apps/madarch/src/composition.ts";
import { compositionPermissions, presetPluginIds } from "../apps/madarch/src/entities.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { compose } from "../apps/madarch/src/main.ts";
import {
  installLocalization,
  localization,
  metadataTitle,
  type Localization,
} from "../packages/contracts/i18n/src/index.ts";
import { eventsCatalogOperation } from "../packages/contracts/graph/src/operations.ts";
import { operations, type OperationLocales } from "../packages/contracts/operations/src/index.ts";

interface OperationEntry {
  readonly name: string;
  readonly locales: OperationLocales | undefined;
}

const REQUIRED_LANGUAGES = ["en", "ru"] as const;
const FALLBACK_TITLES = new Set(["Label unavailable", "Название недоступно"]);
const EXTRA_PERMISSIONS = [
  "diagram.read",
  "diagram.write",
  "file.read",
  "statement.write",
  "tracker.read",
  "tracker.write",
  "template.read",
  "template.write",
  "auth.manage",
  "workspace.owner",
] as const;

function createTestLocalization(language: (typeof REQUIRED_LANGUAGES)[number]): Localization {
  return {
    language: () => language,
    languages: () => REQUIRED_LANGUAGES,
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_namespace, dictionaries, key) => dictionaries[language]?.[key] ?? "",
  };
}

function checkLanguageEntries(
  entries: readonly OperationEntry[],
  language: (typeof REQUIRED_LANGUAGES)[number],
): string[] {
  installLocalization(createTestLocalization(language));
  const issues: string[] = [];
  for (const entry of entries) {
    const title = metadataTitle(`operation.${entry.name}`, entry.name, entry.locales, true).trim();
    if (!title || FALLBACK_TITLES.has(title) || title === entry.name) {
      issues.push(`${entry.name} (${language}): ${JSON.stringify(title)}`);
    }
  }
  return issues;
}

function findMissingOperationTitles(entries: readonly OperationEntry[]): string[] {
  const previous = localization();
  try {
    return REQUIRED_LANGUAGES.flatMap((language) => checkLanguageEntries(entries, language));
  } finally {
    installLocalization(previous);
  }
}

function createFullAccessHost(workspaceId: string) {
  const permissions = [
    ...new Set([...PLATFORM_PERMISSIONS, ...compositionPermissions(new Set(presetPluginIds())), ...EXTRA_PERMISSIONS]),
  ];
  const access = { principal: { id: "local" }, workspaceId, revision: "1", permissions };
  return readHost({ MADARCH_HOST_ACCESS: JSON.stringify(access) }, true, workspaceId);
}

test("rejects operations without valid en/ru titles (negative fixture)", () => {
  const fixtures: readonly OperationEntry[] = [
    { name: "fixture.missing", locales: undefined },
    { name: "fixture.partial", locales: { en: { title: "Fixture title" } } },
    { name: "fixture.empty", locales: { en: { title: "Fixture title" }, ru: { title: "   " } } },
    { name: "fixture.code", locales: { en: { title: "fixture.code" }, ru: { title: "Название" } } },
    {
      name: "fixture.valid",
      locales: { en: { title: "Valid fixture" }, ru: { title: "Корректная фикстура" } },
    },
  ];
  expect(findMissingOperationTitles(fixtures)).toEqual([
    'fixture.missing (en): "Label unavailable"',
    'fixture.code (en): "fixture.code"',
    'fixture.missing (ru): "Название недоступно"',
    'fixture.partial (ru): "Название недоступно"',
    'fixture.empty (ru): "Название недоступно"',
  ]);
});

test("every runtime operation registered by madarch has non-empty en and ru titles", async () => {
  const { kernel } = compose(createFullAccessHost("ws-locales-check"), undefined, false, "memory");
  await kernel.start();
  try {
    const entries = await kernel.use(operations, (api) =>
      api.list().map((name) => ({ name, locales: api.describe(name)?.locales })),
    );
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.name === "archify.preview")).toBe(true);
    expect(entries.some((entry) => entry.name === "likec4.preview")).toBe(true);
    expect(entries.some((entry) => entry.name === "catalog.dependencies")).toBe(true);
    expect(findMissingOperationTitles(entries)).toEqual([]);
    const entriesByName = new Map(entries.map((entry) => [entry.name, entry]));
    for (const [prefix, title] of [
      ["adr", "Архитектурное решение"],
      ["file", "Файл"],
      ["database", "База данных"],
    ] as const) {
      const link = entriesByName.get(`${prefix}.relation.link`);
      expect(link?.locales).toHaveProperty("ru.title", `Добавление связи (${title})`);
    }
    const { items } = await kernel.use(operations, (api) => eventsCatalogOperation.call(api, {}));
    expect(items.map(({ topic }) => topic).sort()).toEqual(
      kernel
        .events()
        .map(({ topic }) => topic)
        .sort(),
    );
    expect(findMissingOperationTitles(items.map(({ topic, locales }) => ({ name: topic, locales })))).toEqual([]);
  } finally {
    await kernel.stop();
  }
});
