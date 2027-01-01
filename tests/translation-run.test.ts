import { taskTranslation } from "../test-support/translation-test-operations.ts";
import { expect, test } from "bun:test";
import { operations as operationsToken } from "../packages/contracts/operations/src/index.ts";
import { translation } from "../plugins/platform/translation/src/index.ts";
import type { RunFixture } from "./translation-run-fx.ts";
import { abortError, createRunFixture, digestOf, taskEvent } from "./translation-run-fx.ts";

const SEED = { id: "t1", entityType: "task", title: "Hello", description: "World", version: 1 };
type Overlay = {
  revision: number;
  fields: Record<string, { status: string; origin: string; sourceDigest: string }>;
};

async function withFixture<T>(options: Parameters<typeof createRunFixture>[0], fn: (fx: RunFixture) => Promise<T>) {
  const fx = await createRunFixture(options);
  try {
    return await fn(fx);
  } finally {
    await fx.kernel.stop();
  }
}

async function saveManualTitle(fx: RunFixture, revision: number) {
  const sourceDigest = await digestOf("Hello");
  const result = await fx.kernel.use(operationsToken, (ops) =>
    taskTranslation.write.call(ops, {
      id: "t1",
      locale: "ru",
      requestId: "manual-1",
      expectedSourceVersion: 1,
      expectedOverlayRevision: revision,
      fields: { title: { value: "Manual title", sourceVersion: 1, sourceDigest, status: "fresh" } },
    }),
  );
  return result.outcome;
}

test("auto translation commits overlay and passes the run principal", async () => {
  await withFixture({}, async (fx) => {
    await fx.seed(SEED, "seed-1");
    const first = (await fx.runTranslation(taskEvent(1))) as {
      outcome: string;
      value: { status: string; results: { status: string }[] };
    };
    expect([first.outcome, first.value.status]).toEqual(["committed", "completed"]);
    expect(first.value.results[0]?.status).toBe("translated");
    expect(fx.calls[0]?.[2]).toMatchObject({ principalId: "alice", workspaceId: "ws", automationId: "translation" });
    const overlay = (await fx.readOverlay()) as Overlay;
    expect(overlay.fields["title"]).toMatchObject({ origin: "ai", value: "RU:Hello" });
    expect(overlay.fields["description"]).toMatchObject({ origin: "ai", value: "RU:World" });
  });
});

test("auto translation marks stale before AI and preserves manual edits", async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const aiStarted = new Promise<void>((resolve) => (started = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  const onTranslate = async () => {
    calls += 1;
    if (calls !== 2) return;
    started?.();
    await gate;
  };
  await withFixture({ onTranslate }, async (fx) => {
    await fx.seed(SEED, "seed-1");
    await fx.runTranslation(taskEvent(1));
    const overlay = (await fx.readOverlay()) as Overlay;
    expect(await saveManualTitle(fx, overlay.revision)).toBe("committed");
    await fx.seed({ ...SEED, description: "Changed", version: 2 }, "seed-2");
    const pending = fx.runTranslation(taskEvent(2));
    await aiStarted;
    const stale = (await fx.readOverlay()) as Overlay;
    expect(stale.fields["description"]?.status).toBe("stale");
    expect(stale.fields["title"]?.origin).toBe("manual");
    release?.();
    const result = (await pending) as {
      value: { results: { preservedManualFields: string[]; translatedFields: string[] }[] };
    };
    expect(result.value.results[0]?.preservedManualFields).toEqual(["title"]);
    expect(result.value.results[0]?.translatedFields).toEqual(["description"]);
    expect(fx.calls[1]?.[0].items).toEqual({ description: "Changed" });
  });
});

test("languages outside the configured list and empty list skip without AI", async () => {
  await withFixture({}, async (fx) => {
    await fx.seed(SEED, "seed-1");
    const outside = await fx.kernel.use(translation, (svc) =>
      svc.translateRecord({ entityId: "t1", targetLang: "de" }, undefined, {
        entityType: "task",
        sourceLang: "en",
        translationLanguages: ["ru"],
      }),
    );
    expect(outside.status).toBe("skipped_language");
    expect(fx.calls).toHaveLength(0);
    fx.settings.languages = [];
    const empty = (await fx.runTranslation(taskEvent(1))) as {
      value: { status: string; reason: string };
    };
    expect(empty.value).toMatchObject({ status: "skipped", reason: "no_languages" });
    expect(fx.calls).toHaveLength(0);
  });
});

test("disabled AI and cancellation report honestly without writing overlays", async () => {
  await withFixture({ enabled: () => false }, async (fx) => {
    await fx.seed(SEED, "seed-1");
    const disabled = (await fx.runTranslation(taskEvent(1))) as {
      outcome: string;
      value: { status: string; reason: string };
    };
    expect(disabled.outcome).toBe("committed");
    expect(disabled.value).toMatchObject({ status: "skipped", reason: "ai_disabled" });
    expect(fx.calls).toHaveLength(0);
    expect(await fx.readOverlay()).toBeNull();
    const source = await fx.kernel.use(translation, (svc) =>
      svc.readRecordForLang("t1", "ru", { entityType: "task", translationLanguages: ["ru"] }),
    );
    expect(source?.fields).toMatchObject({ title: "Hello", description: "World" });
    expect(source?.status).toBe("source");
    const ac = new AbortController();
    ac.abort(abortError());
    let failure: Error | undefined;
    try {
      await fx.translateAsUser("t1", "ru", ["ru"], ac.signal);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message ?? "").toMatch(/abort|cancel/i);
    expect(fx.calls).toHaveLength(0);
    expect(await fx.readOverlay()).toBeNull();
  });
});
