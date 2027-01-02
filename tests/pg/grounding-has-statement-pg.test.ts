import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { withApp, withAppHome } from "./app-server.ts";

const NOW = "2026-12-20T00:00:00.000Z";
const COMMIT = "a".repeat(40);
const DESCRIPTION = "Processes invoices, payments, and subscriptions.";

async function ownerPost(origin: string, secret: string) {
  const session = await fetch(`${origin}/api/auth/local`, {
    method: "POST",
    body: JSON.stringify({ secret }),
    headers: { origin, "content-type": "application/json" },
  });
  assert.equal(session.status, 204);
  const cookie = session.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "expected owner session cookie");
  return (name: string, body: object) =>
    fetch(`${origin}/api/operations/invoke?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json", "x-madarch-request": "invoke" },
      body: JSON.stringify(body),
    });
}

async function seedFileCitation(
  post: (op: string, body: object) => Promise<Response>,
  id: string,
  docPath: string,
  text: string,
) {
  const digest = createHash("sha256").update(text).digest("hex");
  const citation = { source: "repo", path: docPath, lineStart: 1, lineEnd: 1, commitSha: COMMIT, digest };
  const value = {
    id,
    entityType: "file",
    title: docPath,
    path: docPath,
    content: text,
    fillMode: "deterministic",
    evidence: { ...citation, verifiedAt: NOW },
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: "pg-test-agent",
  };
  const res = await post("graph.apply", {
    requestId: `seed-${id}`,
    changes: [{ kind: "support", value: { id: `node:${id}`, validFrom: NOW, fact: { kind: "node", value } } }],
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { value?: { outcome?: string } };
  assert.equal(body.value?.outcome, "committed", JSON.stringify(body));
  return { kind: "citation" as const, id, ...citation };
}

interface WriteReceipt {
  value?: {
    outcome?: string;
    written?: boolean;
    results?: { ref?: string; action?: string; id?: string; status?: string }[];
  };
}

async function assertGroundedReceipt(post: (op: string, body: object) => Promise<Response>, entityId: string) {
  const events = await post("events.list", {
    category: "all",
    operation: "write",
    outcome: "success",
    topic: "operation.receipt",
  });
  assert.equal(events.status, 200);
  const page = (await events.json()) as {
    value?: {
      items?: { payload?: Record<string, unknown>; presentation?: object; records?: Record<string, unknown> }[];
    };
  };
  const journal = page.value?.items?.find(({ payload }) => payload?.operation === "graph.write");
  assert.ok(journal);
  assert.deepEqual(journal.presentation, { version: 1, family: "operation", operation: "write", result: "success" });
  assert.deepEqual(journal.payload?.target, { kind: "object", entityType: "software-system", id: entityId });
  assert.ok(journal.records?.[entityId]);
}

async function createAndVerifySoftwareSystem(post: (op: string, body: object) => Promise<Response>) {
  const wid = crypto.randomUUID();
  const created = await post("workspace.create", { name: wid, template: "product-management" });
  assert.equal(created.status, 200, await created.clone().text());
  const source = await seedFileCitation(post, "doc-billing-pg-1", "docs/billing.md", DESCRIPTION);
  const write = await post("graph.write", {
    key: `pm-ss-pg-${wid}`,
    create: { type: "software-system", input: { name: "Billing Core", description: DESCRIPTION }, grounding: source },
  });
  assert.equal(write.status, 200, await write.clone().text());
  const receipt = (await write.json()) as WriteReceipt;
  assert.equal(receipt.value?.outcome, "committed", JSON.stringify(receipt));
  assert.equal(receipt.value.written, true);
  const results = receipt.value.results ?? [];
  const entityId = results.find((r) => r.ref === "entity" && r.status === "created")?.id;
  const statementId = results.find((r) => r.ref === "statement" && r.status === "created")?.id;
  assert.ok(entityId && statementId, JSON.stringify(results));
  await assertGroundedReceipt(post, entityId);
  await assertStatementTitle(post, entityId, statementId);
}

async function assertStatementTitle(
  post: Awaited<ReturnType<typeof ownerPost>>,
  entityId: string,
  statementId: string,
) {
  const neighborsRes = await post("graph.neighbors", {
    id: entityId,
    direction: "out",
    relationTypes: ["has-statement"],
  });
  assert.equal(neighborsRes.status, 200, await neighborsRes.clone().text());
  const neighbors = (await neighborsRes.json()) as {
    value: { items: { toId: string; neighbor: { title: string } }[] };
  };
  const statement = neighbors.value.items.find(({ toId }) => toId === statementId);
  assert.equal(statement?.neighbor.title, DESCRIPTION);
  const shown = await post("graph.show", { id: statementId, include: ["fields"] });
  assert.equal(shown.status, 200, await shown.clone().text());
  const record = (await shown.json()) as {
    value: { id: string; title: string; fields: { name: string } };
  };
  assert.equal(record.value.id, statementId);
  assert.equal(record.value.title, statement.neighbor.title);
  assert.match(record.value.fields.name, /^Billing Core \([0-9a-f]{20}\)$/);
  await assertStatementEventTitle(post, statementId);
  await assertStatementFile(post, statementId);
}

async function assertStatementFile(post: Awaited<ReturnType<typeof ownerPost>>, statementId: string) {
  const response = await post("statement.details", { id: statementId });
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as {
    value: { grounds: { resolvedKind?: string; resolvedEvidence?: Record<string, unknown> }[] };
  };
  const file = body.value.grounds.find(({ resolvedKind }) => resolvedKind === "file")?.resolvedEvidence;
  assert.equal(file?.path, "docs/billing.md");
  assert.equal(file.commitSha, COMMIT);
  assert.equal(file.lineStart, 1);
}
async function assertStatementEventTitle(post: Awaited<ReturnType<typeof ownerPost>>, statementId: string) {
  const response = await post("events.list", { category: "all", topic: "entity.created" });
  assert.equal(response.status, 200, await response.clone().text());
  const page = (await response.json()) as {
    value: { items: { records?: Record<string, { title: string }> }[] };
  };
  const record = page.value.items.flatMap(({ records }) => records?.[statementId] ?? [])[0];
  assert.equal(record?.title, DESCRIPTION);
}

void test(
  "real workspace.create product-management commits software-system via create.grounding",
  { timeout: 60000 },
  () => {
    const secret = randomBytes(32).toString("hex");
    return withAppHome((home) =>
      withApp(async ({ origin }) => createAndVerifySoftwareSystem(await ownerPost(origin, secret)), {
        MADARCH_HOME: home,
        MADARCH_PAIRING_APPROVAL: secret,
      }),
    );
  },
);
