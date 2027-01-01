import type { TranslationOptions } from "../plugins/platform/translation/src/types.ts";
import { expect, test } from "bun:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createTranslation, translation } from "../plugins/platform/translation/src/index.ts";

type TranslationPluginOptions = TranslationOptions;
type TranslationService = NonNullable<typeof translation.type>;
type UiOverlay = NonNullable<Awaited<ReturnType<NonNullable<TranslationPluginOptions["uiOverlay"]>["readOverlay"]>>>;
type AiRequest = Parameters<TranslationPluginOptions["ai"]["translate"]>[0];

function createMemoryOverlayStore() {
  const overlays = new Map<string, UiOverlay>();
  return {
    overlays,
    port: {
      readOverlay: (lang: string) => overlays.get(lang),
      writeOverlay: (overlay: UiOverlay) => {
        overlays.set(overlay.lang, overlay);
      },
    },
  };
}

async function withTranslation<T>(
  options: TranslationPluginOptions,
  fn: (service: TranslationService) => Promise<T>,
): Promise<T> {
  const kernel = createKernel({
    plugins: [createTranslation(options)],
    grants: { translation: { read: [], provide: [translation] } },
  });
  await kernel.start();
  try {
    return await kernel.use(translation, fn);
  } finally {
    await kernel.stop();
  }
}

const PLACEHOLDER_CATALOG = {
  "greeting.ok": "Hello {name}, {{count}} messages on madarch",
  "greeting.broken_mustache": "Hello {name}, {{count}} messages",
  "greeting.broken_brace": "Hello {name}, {{count}} messages",
  "brand.distorted": "Welcome to madarch",
  "menu.home": "Home",
};

const PLACEHOLDER_AI_REPLY = {
  "greeting.ok": "Bonjour {name}, {{count}} messages sur madarch",
  "greeting.broken_mustache": "Bonjour {name}, {{nombre}} messages",
  "greeting.broken_brace": "Bonjour {nom}, {{count}} messages",
  "brand.distorted": "Bienvenue dans MadArchApp",
  "menu.home": "   ",
};

const PLURAL_CATALOG = {
  "items.complete": { one: "{{count}} item", other: "{{count}} items" },
  "items.incomplete": { one: "{{count}} file", other: "{{count}} files" },
};

const PLURAL_AI_REPLY = {
  "items.complete::plural::one": "{{count}} элемент",
  "items.complete::plural::few": "{{count}} элемента",
  "items.complete::plural::many": "{{count}} элементов",
  "items.complete::plural::other": "{{count}} элемента",
  "items.incomplete::plural::one": "{{count}} файл",
  "items.incomplete::plural::other": "{{count}} файлов",
};

test("glossary canonicalizes BCP 47 locales, resolves fallbacks, and protects locked names/IDs", async () => {
  const ai = { isEnabled: () => false, translate: () => Promise.resolve({ translations: {} }) };
  const glossary = [
    { canonical: "workspace", translations: { "fr-fr": "espace de travail", fr: "espace" } },
    { canonical: "madarch", translations: {}, doNotTranslate: true },
    { canonical: "ALX-4872", translations: {}, doNotTranslate: true },
  ];
  await withTranslation({ ai, glossary }, async (svc) => {
    expect(svc.canonicalizeLocale("fr-fr")).toBe("fr-FR");
    expect(svc.glossary.lookup("workspace", "fr-FR")).toBe("espace de travail");
    expect(svc.glossary.lookup("workspace", "fr-CA")).toBe("espace");
    expect(svc.glossary.lookup("madarch", "fr")).toBe("madarch");
    expect(svc.glossary.protectedTerms()).toEqual(["madarch", "ALX-4872"]);
    expect(svc.glossary.formatHints("fr")).toContainEqual({ canonical: "madarch", target: "madarch", locked: true });
    await Promise.resolve();
  });
});

test("rejects broken placeholders ({{count}}, {name}) and distorted protected terms without polluting overlay", async () => {
  const store = createMemoryOverlayStore();
  const ai = { isEnabled: () => true, translate: () => Promise.resolve({ translations: PLACEHOLDER_AI_REPLY }) };
  const glossary = [{ canonical: "madarch", translations: {}, doNotTranslate: true }];
  await withTranslation({ ai, uiOverlay: store.port, glossary, now: () => "2026-12-20T12:00:00Z" }, async (svc) => {
    const outcome = await svc.translateUi({ sourceLang: "en", targetLang: "fr", catalog: PLACEHOLDER_CATALOG });
    expect(outcome.status).toBe("translated");
    expect(outcome.translatedKeys).toEqual(["greeting.ok"]);
    expect(outcome.rejected.map((r) => `${r.key}:${r.code}`)).toEqual([
      "greeting.broken_mustache:placeholder_mismatch",
      "greeting.broken_brace:placeholder_mismatch",
      "brand.distorted:protected_term_distorted",
      "menu.home:invalid_entry_shape",
    ]);
    expect(store.overlays.get("fr")?.messages).toEqual({
      "greeting.ok": "Bonjour {name}, {{count}} messages sur madarch",
    });
    expect(await svc.resolveUiMessage("fr", "menu.home", PLACEHOLDER_CATALOG)).toBe("Home");
    store.overlays.set("fr", { lang: "fr", messages: { "menu.home": " " }, updatedAt: "2026-12-20T12:00:00Z" });
    expect(await svc.resolveUiMessage("fr", "menu.home", PLACEHOLDER_CATALOG)).toBe("Home");
  });
});

test("validates required BCP 47 plural forms via Intl.PluralRules for ru and rejects incomplete plurals", async () => {
  const store = createMemoryOverlayStore();
  const ai = { isEnabled: () => true, translate: () => Promise.resolve({ translations: PLURAL_AI_REPLY }) };
  await withTranslation({ ai, uiOverlay: store.port }, async (svc) => {
    expect(svc.requiredPluralCategories("ru")).toEqual(["one", "few", "many", "other"]);
    const outcome = await svc.translateUi({ sourceLang: "en", targetLang: "ru", catalog: PLURAL_CATALOG });
    expect(outcome.translatedKeys).toEqual(["items.complete"]);
    expect(outcome.rejected.filter((r) => r.code === "missing_plural_form").length).toBeGreaterThanOrEqual(2);
    expect(store.overlays.get("ru")?.messages["items.incomplete"]).toBeUndefined();
    expect(store.overlays.get("ru")?.messages["items.complete"]).toEqual({
      one: "{{count}} элемент",
      few: "{{count}} элемента",
      many: "{{count}} элементов",
      other: "{{count}} элемента",
    });
  });
});

test("does not invoke AI when disabled, and serves persisted fr UI overlay after reload without AI", async () => {
  const store = createMemoryOverlayStore();
  let calls = 0;
  let aiEnabled = false;
  const ai = {
    isEnabled: () => aiEnabled,
    translate: (req: AiRequest) => {
      calls += 1;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.items)) out[k] = `[fr] ${v}`;
      return Promise.resolve({ translations: out });
    },
  };
  const fallback = { "menu.home": "Home", "menu.settings": "Settings" };

  await withTranslation({ ai, uiOverlay: store.port }, async (svc) => {
    expect((await svc.translateUi({ sourceLang: "en", targetLang: "fr", catalog: fallback })).status).toBe(
      "skipped_ai_disabled",
    );
    expect(calls).toBe(0);
    aiEnabled = true;
    expect((await svc.translateUi({ sourceLang: "en", targetLang: "fr", catalog: fallback })).status).toBe(
      "translated",
    );
    expect(calls).toBe(1);
  });

  aiEnabled = false;
  await withTranslation({ ai, uiOverlay: store.port }, async (svc) => {
    expect(await svc.resolveUiMessage("fr", "menu.home", fallback)).toBe("[fr] Home");
    expect(await svc.resolveUiMessage("fr", "menu.settings", fallback)).toBe("[fr] Settings");
    expect(calls).toBe(1);
  });
});
