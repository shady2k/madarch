import { expect, test } from "bun:test";
import type { OperationProvider, OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { registryApi, type OperationTable } from "../plugins/platform/operations/src/registry.ts";

const binding = { owner: "fixture", prefix: "fixture" } as const;
const compile = () => () => undefined;

type LocaleFixture = "omit" | Readonly<Record<string, Readonly<Record<string, string | number>>>>;

const INVALID_CASES: ReadonlyArray<{ label: string; name: string; locales: LocaleFixture; expected: string }> = [
  {
    label: "omitted locales",
    name: "fixture.missing",
    locales: "omit",
    expected: "Invalid operation locales for fixture.missing: missing locales",
  },
  {
    label: "partial locales (missing ru)",
    name: "fixture.partial",
    locales: { en: { title: "Fixture title" } },
    expected: "Invalid operation locales for fixture.partial: missing ru.title",
  },
  {
    label: "empty ru.title",
    name: "fixture.empty",
    locales: { en: { title: "Fixture title" }, ru: { title: "   " } },
    expected: "Invalid operation locales for fixture.empty: missing ru.title",
  },
  {
    label: "message key literal in en.title",
    name: "fixture.preview",
    locales: { en: { title: "title" }, ru: { title: "Предпросмотр" } },
    expected: "Invalid operation locales for fixture.preview: en.title must not equal message key",
  },
  {
    label: "trimmed message key literal in ru.title",
    name: "fixture.preview-ru",
    locales: { en: { title: "Preview" }, ru: { title: "  title  " } },
    expected: "Invalid operation locales for fixture.preview-ru: ru.title must not equal message key",
  },
  {
    label: "raw operation name in en.title",
    name: "fixture.raw",
    locales: { en: { title: "fixture.raw" }, ru: { title: "Фикстура" } },
    expected: "Invalid operation locales for fixture.raw: en.title must not equal operation name",
  },
  {
    label: "english fallback placeholder",
    name: "fixture.en-fallback",
    locales: { en: { title: "Label unavailable" }, ru: { title: "Фикстура" } },
    expected: "Invalid operation locales for fixture.en-fallback: en.title must not use fallback placeholder",
  },
  {
    label: "russian fallback placeholder",
    name: "fixture.ru-fallback",
    locales: { en: { title: "Fixture" }, ru: { title: "Название недоступно" } },
    expected: "Invalid operation locales for fixture.ru-fallback: ru.title must not use fallback placeholder",
  },
  {
    label: "non-string extra key in ru dictionary",
    name: "fixture.bad-shape",
    locales: { en: { title: "Fixture" }, ru: { title: "Фикстура", description: 42 } },
    expected: "Invalid operation locales for fixture.bad-shape: invalid locale dictionary shape",
  },
  {
    label: "invalid extra locale tag",
    name: "fixture.bad-tag",
    locales: { en: { title: "Fixture" }, ru: { title: "Фикстура" }, bad_tag: { title: "Invalid" } },
    expected: "Invalid operation locales for fixture.bad-tag: invalid locale dictionary shape",
  },
];

function makeSpec(name: string, locales: LocaleFixture): OperationSpec {
  const base: OperationSpec = {
    name,
    description: "Fixture operation",
    permission: name,
    mode: "read",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    optionalInput: true,
    handler: () => Promise.resolve("ok"),
  };
  return locales === "omit" ? base : { ...base, locales: locales as NonNullable<OperationSpec["locales"]> };
}

function makeProvider(operations: readonly OperationSpec[]): OperationProvider {
  return { owner: binding.owner, prefix: binding.prefix, operations };
}

test("registry.register rejects missing, partial, empty, raw-name, and fallback locales", () => {
  const table: OperationTable = new Map();
  const registry = registryApi(table, () => undefined, compile);

  for (const item of INVALID_CASES) {
    expect(() => registry.register(makeProvider([makeSpec(item.name, item.locales)]), binding), item.label).toThrow(
      item.expected,
    );
    expect(table.has(item.name)).toBe(false);
  }
});

test("registry.register is atomic when one operation in a provider has invalid locales", () => {
  const table: OperationTable = new Map();
  const registry = registryApi(table, () => undefined, compile);
  const valid = makeSpec("fixture.valid", { en: { title: "Valid fixture" }, ru: { title: "Валидная фикстура" } });
  const invalid = makeSpec("fixture.bad", { en: { title: "Only English" } });

  expect(() => registry.register(makeProvider([valid, invalid]), binding)).toThrow(
    "Invalid operation locales for fixture.bad: missing ru.title",
  );
  expect(table.size).toBe(0);
});

test("registry.register accepts valid en/ru titles and supports unregister", () => {
  const table: OperationTable = new Map();
  const registry = registryApi(table, () => undefined, compile);
  const valid = makeSpec("fixture.ok", { en: { title: "Fixture read" }, ru: { title: "Чтение фикстуры" } });

  const unregister = registry.register(makeProvider([valid]), binding);
  expect(table.has("fixture.ok")).toBe(true);
  unregister();
  expect(table.has("fixture.ok")).toBe(false);
});
