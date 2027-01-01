import { archifyPreviewOperation } from "../test-support/archify-preview-operation.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { archifyPreview, classifyArchifyRenderFailure } from "../apps/madarch/src/renderers.ts";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationReceipt } from "../packages/contracts/operation-receipt/src/index.ts";
import { operationRegistry, operations, type OperationProvider } from "../packages/contracts/operations/src/index.ts";
import { archifyRenderer, type RenderOutput, type Renderer } from "../packages/contracts/renderer/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { receiptResponseDetail } from "../plugins/page/logs/src/messages.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createArchify } from "../plugins/renderer/archify/src/index.ts";

const testValidator = { compile: () => () => {}, assertInput: () => {} };

const makeHost = () => ({
  current: () => ({
    principal: { id: "tester" },
    workspaceId: "ws-1",
    revision: "1",
    permissions: ["diagram.read"],
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
});

function makeRegistryPlugins(result: RenderOutput, bridgeTok: ServiceToken<OperationProvider>) {
  let registered: OperationProvider | undefined;
  const registryPlugin: Plugin = {
    manifest: { id: "test-registry", version: "0.1.0", requires: [], provides: [operationRegistry] },
    setup(ctx) {
      ctx.provide(operationRegistry, {
        register: (provider) => {
          registered = provider;
          return () => {
            registered = undefined;
          };
        },
      });
    },
  };
  const fakeRenderer: Renderer = {
    metadata: { id: "archify", category: "renderer", format: "archify", engine: "archify" },
    render: () => Promise.resolve(result),
  };
  const rendererPlugin: Plugin = {
    manifest: { id: "test-archify", version: "0.1.0", requires: [], provides: [archifyRenderer] },
    setup: (ctx) => void ctx.provide(archifyRenderer, fakeRenderer),
  };
  const bridgePlugin: Plugin = {
    manifest: { id: "test-bridge", version: "0.1.0", requires: [operationRegistry], provides: [bridgeTok] },
    setup: (ctx) =>
      void ctx.provide(bridgeTok, {
        owner: "archify-preview",
        prefix: "archify",
        get operations() {
          return registered?.operations ?? [];
        },
      }),
  };
  return [registryPlugin, rendererPlugin, bridgePlugin];
}

function makePreviewKernel(result: RenderOutput, seen: OperationReceipt[]) {
  const bridgeTok: ServiceToken<OperationProvider> = { name: "test.bridge", version: "1.0.0" };
  return createKernel({
    plugins: [
      ...makeRegistryPlugins(result, bridgeTok),
      archifyPreview(),
      createOperations({
        host: makeHost(),
        validator: testValidator,
        providers: [{ token: bridgeTok, owner: "archify-preview", prefix: "archify" }],
        onReceipt: { append: (receipt) => void seen.push(receipt) },
      }),
    ],
    grants: {
      "test-registry": { read: [], provide: [operationRegistry] },
      "test-archify": { read: [], provide: [archifyRenderer] },
      "archify-preview": { read: [operationRegistry, archifyRenderer], provide: [] },
      "test-bridge": { read: [operationRegistry], provide: [bridgeTok] },
      operations: { read: [bridgeTok], provide: [operations] },
    },
  });
}

const DIAGNOSTIC_CASES = [
  {
    diagnostic: {
      code: "ARCHIFY_RENDER_ERROR",
      message:
        "Archify renderer failed: [architecture/component-label-overflow] component=cmp-private-99 label=\x27unprefixed-secret-value-42\x27",
    },
    expectedCode: "render_failed",
    expectedMessage: "Component label does not fit inside its box",
  },
  {
    diagnostic: { code: "RENDERER_STOPPED", message: "stopped /var/secret/path" },
    expectedCode: "render_unavailable",
    expectedMessage: "Archify renderer is unavailable",
  },
  {
    diagnostic: { code: "ABORTED", message: "aborted private-node-id" },
    expectedCode: "render_timeout",
    expectedMessage: "Archify rendering was aborted",
  },
  {
    diagnostic: { code: "ARCHIFY_RENDER_ERROR", message: "Archify renderer failed: random-internal-id secret42" },
    expectedCode: "render_failed",
    expectedMessage: "Archify rendering failed",
  },
  {
    diagnostic: {
      code: "ARCHIFY_RENDER_ERROR",
      message: "Archify renderer produced no output file /tmp/private-dir/out.html",
    },
    expectedCode: "render_output_missing",
    expectedMessage: "Archify renderer produced no output file",
  },
  {
    diagnostic: { code: "ARCHIFY_RENDER_ERROR", message: "Archify renderer failed: request timed out at secret-host" },
    expectedCode: "render_timeout",
    expectedMessage: "Archify rendering timed out",
  },
] as const;

void test("classifyArchifyRenderFailure returns fixed messages and never echoes stderr or identifiers", () => {
  for (const c of DIAGNOSTIC_CASES) {
    const out = classifyArchifyRenderFailure(c.diagnostic);
    assert.equal(out.code, c.expectedCode);
    assert.equal(out.message, c.expectedMessage);
    assert.doesNotMatch(
      out.message,
      /cmp-private-99|unprefixed-secret-value-42|secret42|private-node-id|private-dir|secret-host/,
    );
  }
  assert.deepEqual(classifyArchifyRenderFailure(undefined), {
    diagnosticId: "render_failed",
    code: "render_failed",
    message: "Archify rendering failed",
  });
});

const PREVIEW_RECEIPT_CASES = [
  {
    diagnosticMessage:
      "Archify renderer failed: [architecture/component-label-overflow] Component \x27cmp-customer-secret-77\x27 label \x27INTERNAL_PROJECT_TOKEN_987654\x27 overflows its box",
    expectedCode: "render_failed",
    expectedMessage: "Component label does not fit inside its box",
    forbidden: ["cmp-customer-secret-77", "INTERNAL_PROJECT_TOKEN_987654", "overflows its box"],
  },
  {
    diagnosticMessage: "Archify renderer failed: unexpected stderr mentioning customer-db-password-plain and entity-42",
    expectedCode: "render_failed",
    expectedMessage: "Archify rendering failed",
    forbidden: ["customer-db-password-plain", "entity-42", "unexpected stderr"],
  },
] as const;

async function assertPreviewReceiptCase(c: (typeof PREVIEW_RECEIPT_CASES)[number]): Promise<void> {
  const seen: OperationReceipt[] = [];
  const output: RenderOutput = {
    format: "archify",
    status: "error",
    surface: "card",
    source: "{}",
    diagnostics: [{ severity: "error", code: "ARCHIFY_RENDER_ERROR", message: c.diagnosticMessage }],
  };
  const kernel = makePreviewKernel(output, seen);
  await kernel.start();
  try {
    await assert.rejects(
      () => kernel.use(operations, (o) => archifyPreviewOperation.call(o, { source: '{"title":"Demo"}' })),
      /Operation failed/,
    );
    const [receipt] = seen;
    assert.ok(receipt);
    assert.equal(receipt.outcome, "failed");
    assert.ok(receipt.response);
    assert.equal(receipt.response.kind, "internal");
    assert.equal(receipt.response.code, c.expectedCode);
    assert.equal(receipt.response.message, c.expectedMessage);
    for (const secret of c.forbidden) {
      assert.equal((receipt.response.message ?? "").includes(secret), false, `leaked ${secret}`);
    }
  } finally {
    await kernel.stop();
  }
}

void test("archify.preview receipt stores fixed diagnostic message without leaking raw stderr", async () => {
  for (const c of PREVIEW_RECEIPT_CASES) {
    await assertPreviewReceiptCase(c);
  }
});

const makeLocale = (language: string): Localization => ({
  language: () => language,
  languages: () => [language],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_namespace, dicts, key) => dicts[language]?.[key] ?? dicts.en?.[key] ?? key,
});

function makeBridgePlugins(rendererPlugin: Plugin, bridgeTok: ServiceToken<OperationProvider>) {
  let registered: OperationProvider | undefined;
  const registryPlugin: Plugin = {
    manifest: { id: "test-registry", version: "0.1.0", requires: [], provides: [operationRegistry] },
    setup(ctx) {
      ctx.provide(operationRegistry, {
        register: (provider) => {
          registered = provider;
          return () => {
            registered = undefined;
          };
        },
      });
    },
  };
  const bridgePlugin: Plugin = {
    manifest: { id: "test-bridge", version: "0.1.0", requires: [operationRegistry], provides: [bridgeTok] },
    setup: (ctx) =>
      void ctx.provide(bridgeTok, {
        owner: "archify-preview",
        prefix: "archify",
        get operations() {
          return registered?.operations ?? [];
        },
      }),
  };
  return [registryPlugin, rendererPlugin, bridgePlugin];
}

function makeRealArchifyKernel(seen: OperationReceipt[]) {
  const bridgeTok: ServiceToken<OperationProvider> = { name: "test.bridge.real", version: "1.0.0" };
  return createKernel({
    plugins: [
      ...makeBridgePlugins(createArchify(), bridgeTok),
      archifyPreview(),
      createOperations({
        host: makeHost(),
        validator: testValidator,
        providers: [{ token: bridgeTok, owner: "archify-preview", prefix: "archify" }],
        onReceipt: { append: (receipt) => void seen.push(receipt) },
      }),
    ],
    grants: {
      "test-registry": { read: [], provide: [operationRegistry] },
      archify: { read: [], provide: [archifyRenderer] },
      "archify-preview": { read: [operationRegistry, archifyRenderer], provide: [] },
      "test-bridge": { read: [operationRegistry], provide: [bridgeTok] },
      operations: { read: [bridgeTok], provide: [operations] },
    },
  });
}

function assertNoSecrets(text: string | undefined, secrets: readonly string[]): void {
  assert.ok(text);
  for (const secret of secrets) assert.equal(text.includes(secret), false, `leaked ${secret}`);
}

void test("real archify renderer failure produces localized receipt without leaking label or id", async () => {
  const secretLabel = "EXTREMELY_LONG_CONFIDENTIAL_COMPONENT_LABEL_THAT_CANNOT_FIT_INSIDE_BOX_99999";
  const secretId = "cmp-private-overflow-42";
  const source = JSON.stringify({
    schema_version: 1,
    diagram_type: "architecture",
    meta: { title: "Failure Check", output: "diagram.html" },
    components: [{ id: secretId, label: secretLabel, type: "backend", pos: [100, 100], size: [-10, 48] }],
    connections: [],
  });
  const seen: OperationReceipt[] = [];
  const kernel = makeRealArchifyKernel(seen);
  const previousLocale = localization();
  await kernel.start();
  try {
    await assert.rejects(
      () => kernel.use(operations, (o) => archifyPreviewOperation.call(o, { source })),
      /Operation failed/,
    );
    const [receipt] = seen;
    assert.ok(receipt?.response);
    assert.equal(receipt.outcome, "failed");
    assert.equal(receipt.response.kind, "internal");
    assert.equal(receipt.response.code, "render_failed");
    assert.equal(receipt.response.message, "Archify rendering failed");
    assertNoSecrets(receipt.response.message, [secretLabel, secretId]);
    installLocalization(makeLocale("ru"));
    const detail = receiptResponseDetail({
      topic: "operation.receipt",
      payload: { outcome: receipt.outcome, response: receipt.response },
    });
    assert.ok(detail);
    assert.equal(detail.code, "render_failed");
    assert.equal(detail.message, "Не удалось отрендерить диаграмму Archify");
    assertNoSecrets(detail.message, [secretLabel, secretId]);
  } finally {
    installLocalization(previousLocale);
    await kernel.stop();
  }
});

void test("archify.preview converts invalid JSON and non-object sources to preview_source_rejected receipt", async () => {
  const secretToken = "PRIVATE_SNIPPET_TOKEN_98765";
  const cases = [`{invalid-${secretToken}`, "null", "[]", "42", '"just-a-string"'];
  for (const source of cases) {
    const seen: OperationReceipt[] = [];
    const kernel = makePreviewKernel(
      { format: "archify", status: "ok", surface: "card", source: "{}", html: "<html></html>", diagnostics: [] },
      seen,
    );
    await kernel.start();
    try {
      await assert.rejects(
        () => kernel.use(operations, (o) => archifyPreviewOperation.call(o, { source })),
        /Operation failed/,
      );
      const [receipt] = seen;
      assert.ok(receipt?.response);
      assert.equal(receipt.outcome, "failed");
      assert.equal(receipt.response.kind, "internal");
      assert.equal(receipt.response.code, "preview_source_rejected");
      assert.equal(receipt.response.message, "Archify source must be a valid JSON object");
      assertNoSecrets(receipt.response.message, [secretToken]);
    } finally {
      await kernel.stop();
    }
  }
});
