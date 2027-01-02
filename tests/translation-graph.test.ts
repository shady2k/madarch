import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { TranslationOptions } from "../plugins/platform/translation/src/types.ts";
import { expect, test } from "bun:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createTranslation, translation } from "../plugins/platform/translation/src/index.ts";

type Opts = TranslationOptions;
type Svc = NonNullable<typeof translation.type>;
type Port = NonNullable<Opts["graph"]>;
type Rec = NonNullable<Awaited<ReturnType<Port["readRecord"]>>>;
type TrRec = NonNullable<Awaited<ReturnType<Port["readTranslations"]>>>;
type WriteIn = Parameters<Port["writeTranslations"]>[0];
type AiReq = Parameters<Opts["ai"]["translate"]>[0];
type AiRes = Awaited<ReturnType<Opts["ai"]["translate"]>>;

const ARCHITECTURE_OVERVIEW_SHA256 = "85fcad1127d88c10bde095de9e4d17824bf64386d9a50f8da3be1817d5bc50d2";

function makeStore(initial: readonly Rec[]) {
  const records = new Map<string, Rec>(initial.map((r) => [r.entityId, r]));
  const translations = new Map<string, TrRec>();
  const keyOf = (id: string, lang: string) => `${id}::${lang}`;
  return {
    records,
    translations,
    port: {
      readRecord: (id: string) => records.get(id),
      readTranslations: (id: string, lang: string) => translations.get(keyOf(id, lang)),
      writeTranslations: (input: WriteIn) => {
        const key = keyOf(input.entityId, input.lang);
        const cur = translations.get(key);
        const rev = cur?.revision ?? 0;
        if (rev !== input.expectedRevision) {
          const empty = { entityId: input.entityId, lang: input.lang, revision: 0, fields: {} };
          return { applied: false as const, current: cur ?? empty };
        }
        translations.set(key, { entityId: input.entityId, lang: input.lang, revision: rev + 1, fields: input.fields });
        return { applied: true as const, revision: rev + 1 };
      },
    },
  };
}

async function withTranslation<T>(options: Opts, fn: (svc: Svc) => Promise<T>) {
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

function makePrefixAi(prefix: string, isEnabled: () => boolean) {
  const seen: AiReq[] = [];
  return {
    seen,
    port: {
      isEnabled,
      translate: (req: AiReq) => {
        seen.push(req);
        const out = Object.fromEntries(Object.entries(req.items).map(([k, v]) => [k, `${prefix}${v}`]));
        return Promise.resolve({ translations: out });
      },
    },
  };
}

const rec = (entityId: string, fields: GraphRow, translatableFields?: readonly string[], sourceVersion = 1): Rec => ({
  entityId,
  sourceLang: "en",
  sourceVersion,
  fields,
  ...(translatableFields ? { translatableFields } : {}),
});

test("translates only schema-allowed textual fields and records Web Crypto SHA-256 digest", async () => {
  const fields = {
    id: "ent-1",
    status: "active",
    parentId: "ent-0",
    relations: ["ent-2"],
    filePath: "plugins/platform/translation/src/index.ts",
    code: "export const x = 1;",
    quote: "Exact verbatim citation",
    title: "Architecture overview",
    summary: "Tracks ALX-4872 and runs `bun run check` cleanly.",
  };
  const store = makeStore([rec("ent-1", fields, ["title", "summary"], 3)]);
  const ai = makePrefixAi("[fr] ", () => true);
  await withTranslation({ ai: ai.port, graph: store.port, now: () => "2026-12-20T12:00:00Z" }, async (svc) => {
    const out = await svc.translateRecord({ entityId: "ent-1", targetLang: "fr" });
    expect(out.status).toBe("translated");
    expect(out.translatedFields).toEqual(["title", "summary"]);
    expect(ai.seen[0]?.items).toEqual({ title: fields.title, summary: fields.summary });
    expect(store.translations.get("ent-1::fr")?.fields.title).toMatchObject({
      lang: "fr",
      sourceVersion: 3,
      sourceDigest: ARCHITECTURE_OVERVIEW_SHA256,
    });
    expect(store.translations.get("ent-1::fr")?.fields.status).toBeUndefined();
  });
});

test("requires owner-declared fields even when a caller supplies its own allowlist", async () => {
  const fields = {
    id: "dgm-1",
    format: "mermaid",
    content: "flowchart TD\nA --> B",
    status: "active",
    filePath: "docs/arch.mmd",
    title: "System map",
    description: "Core components",
  };
  const store = makeStore([rec("dgm-1", fields)]);
  const ai = makePrefixAi("[fr] ", () => true);
  await withTranslation({ ai: ai.port, graph: store.port }, async (svc) => {
    const fieldPolicy = { translatableFields: ["title"] };
    expect((await svc.translateRecord({ entityId: "dgm-1", targetLang: "fr", fieldPolicy })).status).toBe("up_to_date");
    expect(ai.seen).toHaveLength(0);
    store.records.set("dgm-1", rec("dgm-1", fields, ["title", "description"]));
    const out = await svc.translateRecord({
      entityId: "dgm-1",
      targetLang: "fr",
      fieldPolicy: { translatableFields: ["title", "description", "status", "filePath", "id"] },
    });
    expect(out.translatedFields).toEqual(["title", "description"]);
    expect(ai.seen).toHaveLength(1);
    expect(ai.seen[0]?.items).toEqual({ title: "System map", description: "Core components" });
  });
});

test("preserves concurrent manual edit saved while AI translation is in flight via CAS", async () => {
  const store = makeStore([rec("ent-race", { title: "Release notes", body: "Initial release." }, ["title", "body"])]);
  let resolveAi: ((r: AiRes) => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((r) => (markStarted = r));
  const ai = {
    isEnabled: () => true,
    translate: () => {
      markStarted?.();
      return new Promise<AiRes>((r) => (resolveAi = r));
    },
  };
  await withTranslation({ ai, graph: store.port }, async (svc) => {
    const pending = svc.translateRecord({ entityId: "ent-race", targetLang: "fr" });
    await started;
    await svc.saveManualEdit({ entityId: "ent-race", targetLang: "fr", field: "title", value: "Notes de version" });
    resolveAi?.({ translations: { title: "AI-FR: Release notes", body: "AI-FR: Initial release." } });
    const out = await pending;
    expect(out.preservedManualFields).toEqual(["title"]);
    expect(out.translatedFields).toEqual(["body"]);
    expect(store.translations.get("ent-race::fr")?.fields.title).toMatchObject({
      value: "Notes de version",
      origin: "manual",
    });
    expect(store.translations.get("ent-race::fr")?.fields.body?.value).toBe("AI-FR: Initial release.");
  });
});

test("protects manual edits unless force=true and re-translates only stale fields", async () => {
  const base = { status: "active", title: "Platform guide", summary: "First draft." };
  const store = makeStore([rec("page-1", base, ["title", "summary"])]);
  const ai = makePrefixAi("[fr] ", () => true);
  await withTranslation({ ai: ai.port, graph: store.port }, async (svc) => {
    await svc.saveManualEdit({ entityId: "page-1", targetLang: "fr", field: "title", value: "Guide manuel" });
    const first = await svc.translateRecord({ entityId: "page-1", targetLang: "fr" });
    expect(first.preservedManualFields).toEqual(["title"]);
    expect(first.translatedFields).toEqual(["summary"]);
    store.records.set("page-1", rec("page-1", { ...base, summary: "Updated draft." }, ["title", "summary"], 2));
    expect((await svc.markStale("page-1", ["fr"])).markedByLang.fr).toEqual(["summary"]);
    expect((await svc.translateRecord({ entityId: "page-1", targetLang: "fr" })).translatedFields).toEqual(["summary"]);
    const forced = await svc.translateRecord({ entityId: "page-1", targetLang: "fr", force: true });
    expect(forced.translatedFields).toEqual(["title", "summary"]);
    expect(store.translations.get("page-1::fr")?.fields.title?.origin).toBe("ai");
  });
});

test("does not restore deleted fields or overwrite structured fields on read", async () => {
  const store = makeStore([
    rec("page-3", { title: "Guide", summary: "Old summary.", notes: "Old note." }, ["title", "summary", "notes"]),
  ]);
  const ai = makePrefixAi("[fr] ", () => true);
  await withTranslation({ ai: ai.port, graph: store.port }, async (svc) => {
    await svc.translateRecord({ entityId: "page-3", targetLang: "fr" });
    const stored = store.translations.get("page-3::fr");
    if (stored?.fields.summary) {
      const stale = { ...stored.fields.summary, status: "stale" as const };
      store.translations.set("page-3::fr", { ...stored, fields: { ...stored.fields, summary: stale } });
    }
    store.records.set("page-3", rec("page-3", { title: "Guide", notes: { blocks: ["v2"] } }, ["title", "notes"], 2));
    const resolved = await svc.readRecordForLang("page-3", "fr");
    expect(resolved?.fields).toEqual({ title: "[fr] Guide", notes: { blocks: ["v2"] } });
    expect(resolved?.staleFields).toEqual([]);
    expect(resolved?.translations.summary).toBeUndefined();
    expect(resolved?.translations.notes).toBeUndefined();
  });
});

test("skips AI when disabled, serves persisted fr page after reload, and rejects distorted code/IDs", async () => {
  const fields = { status: "active", title: "Guide", summary: "See ALX-4872 and run `bun run check`." };
  const store = makeStore([rec("page-2", fields, ["title", "summary"])]);
  let aiEnabled = false;
  let distort = false;
  const ai = {
    isEnabled: () => aiEnabled,
    translate: (req: AiReq) =>
      Promise.resolve({
        translations: distort
          ? { summary: "Voir ALX-9999 et `bun test`." }
          : Object.fromEntries(Object.entries(req.items).map(([k, v]) => [k, `[fr] ${v}`])),
      }),
  };
  await withTranslation({ ai, graph: store.port }, async (svc) => {
    expect((await svc.translateRecord({ entityId: "page-2", targetLang: "fr" })).status).toBe("skipped_ai_disabled");
    aiEnabled = true;
    distort = true;
    expect(
      (await svc.translateRecord({ entityId: "page-2", targetLang: "fr", fields: ["summary"] })).rejected[0]?.code,
    ).toBe("protected_term_distorted");
    distort = false;
    await svc.translateRecord({ entityId: "page-2", targetLang: "fr" });
  });
  aiEnabled = false;
  await withTranslation({ ai, graph: store.port }, async (svc) => {
    expect((await svc.readRecordForLang("page-2", "fr"))?.fields).toMatchObject({
      status: "active",
      title: "[fr] Guide",
    });
  });
});
