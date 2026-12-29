import assert from "node:assert/strict";
import { test } from "node:test";
import { scanLoadingSource } from "../gates/ui-loading-policy.ts";

void test("ui-loading-policy allows strip indicator and visually hidden labels", () => {
  const ok = `
    export function View({ context }: any) {
      const PageLoading = context.component("ui.page-loading");
      return (
        <div>
          <PageLoading label={t("loading")} variant="strip" />
          <span className="ui-visually-hidden">{t("loading")}</span>
          <span className="sr-only">Загрузка…</span>
        </div>
      );
    }
  `;
  assert.deepEqual(scanLoadingSource("plugins/page/demo/src/browser.tsx", ok), []);
});

void test("ui-loading-policy rejects ui.skeleton", () => {
  const bad = `
    export function View({ context }: any) {
      const Skeleton = context.component("ui.skeleton");
      return <Skeleton label={t("loading")} />;
    }
  `;
  const vs = scanLoadingSource("plugins/page/demo/src/browser.tsx", bad);
  assert.ok(vs.some((v) => v.rule === "ui-loading/no-skeleton"));
});

void test("ui-loading-policy rejects spinner classes and variant='page'", () => {
  const badSpinner = `<div className="page-loading-spinner" />`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badSpinner).some((v) => v.rule === "ui-loading/no-spinner"),
  );

  const badCold = `<div className="page-loading-cold" />`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badCold).some((v) => v.rule === "ui-loading/no-spinner"),
  );

  const badAnimateSpin = `<span className="size-3 motion-safe:animate-spin" />`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badAnimateSpin).some(
      (v) => v.rule === "ui-loading/no-spinner",
    ),
  );

  const badVariant = `<PageLoading label={t("loading")} variant="page" />`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badVariant).some((v) => v.rule === "ui-loading/no-spinner"),
  );
});

void test("ui-loading-policy rejects visible loading text and empty.title loading labels", () => {
  const badJsxKey = `export function View() { return <p className="text-muted">{t("loading")}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badJsxKey).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badRuLiteral = `export function View() { return <p>Загрузка…</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badRuLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badEnLiteral = `export function View() { return <p>Loading…</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badEnLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );
});

void test("ui-loading-policy rejects plain Loading literal and conditional t(loading)", () => {
  const badPlainEnLiteral = `export function View() { return <p>Loading</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badPlainEnLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badConditionalKey = `export function View({ busy }: any) { return <p>{busy ? t("loading") : null}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badConditionalKey).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badTernaryKey = `export function View({ loading }: any) { return <p>{loading ? t("loading") : t("empty")}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badTernaryKey).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );
});

void test("ui-loading-policy rejects string literals in JSX expressions", () => {
  const badJsxStringLiteral = `export function View() { return <p>{"Loading"}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badJsxStringLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badConditionalLiteral = `export function View({ busy }: any) { return <p>{busy ? "Загрузка…" : null}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badConditionalLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badLogicalLiteral = `export function View({ busy }: any) { return <p>{busy && "Загрузка"}</p>; }`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badLogicalLiteral).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );

  const badEmptyTitle = `const opts = { empty: { title: t("loading") } };`;
  assert.ok(
    scanLoadingSource("plugins/page/demo/src/browser.tsx", badEmptyTitle).some(
      (v) => v.rule === "ui-loading/no-visible-loading-text",
    ),
  );
});
