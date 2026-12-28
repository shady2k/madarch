import "./dom.ts";
import { expect, test } from "bun:test";
import { installLocalization, localization, messages, metadataTitle } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";

const dictionaries = {
  en: { title: "Records", records_one: "{{count}} record", records_other: "{{count}} records" },
  ru: {
    title: "Записи",
    records_one: "{{count}} запись",
    records_few: "{{count}} записи",
    records_many: "{{count}} записей",
    records_other: "{{count}} записи",
  },
};
const t = messages("test.records", dictionaries);

test("English fallback interpolates values and selects plural forms before boot", () => {
  expect(t("records", { count: 1 })).toBe("1 record");
  expect(t("records", { count: 2 })).toBe("2 records");
});

function stubBrowser() {
  const language = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const oldLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
  const document = {
    documentElement: {
      lang: "en",
      getAttribute: () => "en",
    },
  };
  const saved = new Map([["madarch.language", "fr-CA"]]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: saved.get.bind(saved), setItem: saved.set.bind(saved) },
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["ru-RU"] });
  const reset = () => {
    if (oldLanguages) Object.defineProperty(navigator, "languages", oldLanguages);
    else Reflect.deleteProperty(navigator, "languages");
    if (language) Object.defineProperty(globalThis, "localStorage", language);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument);
    else Reflect.deleteProperty(globalThis, "document");
  };
  return { saved, document, reset };
}

test("resolves the saved locale, applies overlays and reports live language changes", async () => {
  const priorRuntime = localization();
  const { saved, document, reset } = stubBrowser();
  try {
    const stop = await bootLocalization({ "test.records": { "fr-CA": { title: "Dossiers" } } });
    const runtime = localization();
    expect(runtime?.language()).toBe("fr-CA");
    expect(document.documentElement.lang).toBe("fr-CA");
    expect(t("title")).toBe("Dossiers");
    expect(t("records", { count: 2 })).toBe("2 records");
    const changed: string[] = [];
    const unsubscribe = runtime?.subscribe(() => changed.push(t("title")));
    runtime?.select("ru");
    unsubscribe?.();
    expect(changed).toEqual(["Записи"]);
    expect(saved.get("madarch.language")).toBe("ru");
    expect(document.documentElement.lang).toBe("ru");
    expect([1, 2, 5, 1.5].map((count) => t("records", { count }))).toEqual([
      "1 запись",
      "2 записи",
      "5 записей",
      "1.5 записи",
    ]);
    stop();
    expect(localization()).toBeUndefined();
    expect(document.documentElement.lang).toBe("en");
    expect(t("title")).toBe("Records");
    saved.clear();
    await bootLocalization({ "test.records": null });
    expect(localization()?.language()).toBe("ru");
    expect(t("title")).toBe("Записи");
  } finally {
    reset();
    installLocalization(priorRuntime);
  }
});

test("keeps distinct metadata titles for events and operations sharing one plugin", async () => {
  const priorRuntime = localization();
  const { saved, reset } = stubBrowser();
  try {
    saved.set("madarch.language", "ru");
    await bootLocalization({});
    const title = (en: string, ru: string) => ({ en: { title: en }, ru: { title: ru } });
    const titles = [
      metadataTitle("example.plugin", "event.created", title("Created", "Создано")),
      metadataTitle("example.plugin", "event.updated", title("Updated", "Изменено")),
      metadataTitle("example.plugin", "operation.create", title("Create", "Создать")),
      metadataTitle("example.plugin", "operation.delete", title("Delete", "Удалить")),
    ];
    expect(titles).toEqual(["Создано", "Изменено", "Создать", "Удалить"]);
  } finally {
    reset();
    installLocalization(priorRuntime);
  }
});

test("loads additional dictionaries into an already-seen namespace and preserves overlays", async () => {
  const priorRuntime = localization();
  const { saved, reset } = stubBrowser();
  try {
    saved.set("madarch.language", "ru");
    await bootLocalization({ "page.settings": { ru: { "custom-overlay": "Из оверлея" } } });
    const partial = messages("page.settings", { en: { title: "Settings" }, ru: { title: "Настройки" } });
    expect(partial("title")).toBe("Настройки");

    const full = messages("page.settings", {
      en: { title: "Settings", "tab-admin": "Administration", "custom-overlay": "From dict" },
      ru: { title: "Настройки", "tab-admin": "Администрирование", "custom-overlay": "Из словаря" },
    });
    expect(full("tab-admin")).toBe("Администрирование");
    expect(full("custom-overlay")).toBe("Из оверлея");
  } finally {
    reset();
    installLocalization(priorRuntime);
  }
});
