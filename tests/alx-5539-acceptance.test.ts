import { z } from "zod";
import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import type { Audit, Actor } from "../packages/contracts/audit/src/index.ts";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { operationActor } from "../packages/contracts/operations/src/index.ts";
import { clientHost } from "../packages/operation-scope/src/index.ts";
import { formatLastUsed } from "../plugins/page/settings/src/pairing-model.ts";

const previous = localization();
afterEach(() => {
  installLocalization(previous);
});
function ruLocalization(): Localization {
  return {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key) => dicts.ru?.[key] ?? dicts.en?.[key] ?? key,
  };
}
test("connected clients date follows the active UI locale", () => {
  installLocalization(ruLocalization());
  const russian = formatLastUsed("2026-12-26T00:00:57Z");
  assert.equal(/\d{1,2}\/\d{1,2}\/\d{4}/.test(russian), false);
  assert.match(russian, /2026/);
  assert.match(russian, /дек/);
  installLocalization({
    ...ruLocalization(),
    language: () => "en",
  });
  const english = formatLastUsed("2026-12-26T00:00:57Z");
  assert.match(english, /2026/);
  assert.match(english, /Dec/);
});
test("operationActor uses client name from audit and keeps local owner as local", () => {
  const audit = (actor: Actor): Audit => ({
    actor,
    via: "system",
    effectivePrincipal: { id: actor.id, revision: "1", scope: { permissions: [] } },
  });
  assert.equal(
    operationActor({
      principal: { id: "local" },
      audit: audit({ kind: "system", id: "local", name: "Local owner" }),
    }),
    "local",
  );
  assert.equal(
    operationActor({
      principal: { id: "owner" },
      audit: audit({ kind: "agent", id: "grant-1", name: "Test CLI" }),
    }),
    "Test CLI",
  );
  assert.equal(
    operationActor({
      principal: { id: "owner" },
      audit: audit({ kind: "agent", id: "grant-1", name: "" }),
    }),
    "grant-1",
  );
  assert.equal(operationActor({ principal: { id: "owner" } }), "owner");
});
test("delegated client access does not inherit opaque host data", () => {
  const access = {
    workspaceId: "ws-a",
    revision: "1",
    principal: { id: "local" },
    permissions: ["task.read"],
    signal: new AbortController().signal,
    opaque: { session: "local-only" },
  };
  const base = { current: () => access, subscribe: () => () => {}, permissionsFor: () => ["task.read"] };
  for (const via of ["cli", "mcp"] as const) {
    const delegated = clientHost(base, {
      principalId: "delegate",
      grantId: "grant-1",
      workspaceId: access.workspaceId,
      revision: access.revision,
      actions: ["read"],
      types: ["task"],
      live: () => true,
      via,
    }).current();
    assert.equal(delegated.principal.id, "delegate");
    assert.equal(delegated.opaque, undefined);
  }
  assert.deepEqual(base.current().opaque, { session: "local-only" });
});
function clientActor(overrides: NonNullable<Parameters<typeof clientHost>[1]> = {}) {
  const signal = new AbortController().signal;
  const base = {
    current: () => ({
      workspaceId: "ws-a",
      revision: "1",
      principal: { id: "local" },
      permissions: ["task.read", "task.write"],
      signal,
    }),
    subscribe: () => () => {},
    permissionsFor: () => ["task.read", "task.write"],
  };
  const host = clientHost(base, {
    principalId: "owner",
    grantId: "grant-1",
    workspaceId: "ws-a",
    revision: "1",
    actions: ["read"],
    types: ["task"],
    live: () => true,
    ...overrides,
  });
  return z
    .object({
      actor: z.object({ kind: z.literal("agent"), id: z.string(), name: z.string() }),
      via: z.enum(["cli", "mcp"]),
    })
    .parse(host.current());
}
test("paired CLI and MCP clients propagate their name as operation actor", () => {
  const cli = clientActor({ via: "cli", name: "Test CLI" });
  assert.deepEqual(cli.actor, { kind: "agent", id: "grant-1", name: "Test CLI" });
  assert.equal(cli.via, "cli");
  const fallbackCli = clientActor({ via: "cli" });
  assert.deepEqual(fallbackCli.actor, { kind: "agent", id: "grant-1", name: "CLI client" });
  const fallbackMcp = clientActor({ via: "mcp" });
  assert.deepEqual(fallbackMcp.actor, { kind: "agent", id: "grant-1", name: "MCP client" });
});
