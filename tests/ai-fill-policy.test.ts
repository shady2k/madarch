import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";

const makeProposal = (docId: string) =>
  JSON.stringify({
    status: "complete",
    proposals: [
      {
        fact: {
          intent: "entity",
          ref: "svc:billing",
          entityKind: "service",
          fields: { key: "billing-api", name: "Биллинг API", summary: "Handles payments" },
        },
        citation: { id: docId, lineStart: 1, lineEnd: 3 },
      },
    ],
  });

async function seedAndFindDoc(ops: Operations, dir: string): Promise<string> {
  const def = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir } })) as {
    value: { status: string; producers: { producerId: string }[] };
  };
  assert.equal(def.value.status, "completed");
  assert.ok(def.value.producers.every((p) => p.producerId !== "agent"));
  const search = (await ops.invoke("graph.search", { type: "document" })) as { items: { id: string }[] };
  assert.ok(search.items[0]?.id);
  return search.items[0].id;
}

void test("default fill spends 0 tokens, reads workspace contentLanguage without request field, and passes tool contracts", async () => {
  const fx = makeMdFixture();
  let [aiCalls, instructions] = [0, ""];
  let receivedTools: readonly { name: string; parameters?: Readonly<Record<string, unknown>> }[] = [];
  const { kernel } = makeKWithHost(
    ({ open, input }) => {
      aiCalls++;
      [instructions, receivedTools] = [open.instructions, open.tools];
      if (aiCalls === 1) {
        const show = open.tools.find((t) => t.name === "graph.show");
        const reqKey = (show?.parameters?.required as string[] | undefined)?.[0];
        assert.equal(reqKey, "id");
        return Promise.resolve({
          output: { kind: "toolCall", callId: "c1", name: "graph.show", input: { [reqKey]: "missing-id" } },
          usage: { kind: "reported", totalTokens: 10 },
        });
      }
      assert.equal(input.kind, "toolResult");
      return Promise.resolve({ output: { kind: "text", text: "not-valid-json" }, usage: { kind: "reported", totalTokens: 10 } });
    },
    { resolveContentLanguage: (ws) => (ws === "g-fill" ? "ru" : undefined) },
  );
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await seedAndFindDoc(ops, fx.dir);
      assert.equal(aiCalls, 0);
      const ag = (await ops.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["agent"],
        budget: { maxTurns: 3, maxTokens: 100 },
      })) as { value: { status: string; problems: { message: string }[] } };
      assert.equal(ag.value.status, "partial");
      assert.ok(ag.value.problems.some((p) => p.message.includes("Invalid agent turn")));
      assert.ok(!instructions.includes("Use the language of its sources") && instructions.includes('"ru"') && instructions.includes("strictly verbatim"));
      assert.ok(instructions.includes('"fact"') && instructions.includes('"citation"') && instructions.includes('"lineStart"'));
      const textTool = receivedTools.find((t) => t.name === "graph.text");
      assert.deepEqual(textTool?.parameters?.required, ["id", "lineStart", "lineEnd"]);
    });
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});

void test("revoking ai.use, policy timeoutMs, or unknown usage stops non-empty proposals before write", async () => {
  const fx = makeMdFixture();
  let [docId, scenario] = ["", "revoke" as "revoke" | "timeout" | "unknown"];
  const { kernel, host } = makeKWithHost(
    async () => {
      const payload = makeProposal(docId);
      if (scenario === "unknown") return { output: { kind: "text", text: payload }, usage: { kind: "unknown" } };
      if (scenario === "revoke") {
        void Promise.resolve()
          .then(() => Promise.resolve())
          .then(() => Promise.resolve())
          .then(() => host.update({ permissions: host.current().permissions.filter((p) => p !== "ai.use") }));
        return { output: { kind: "text", text: payload }, usage: { kind: "reported", totalTokens: 15 } };
      }
      await new Promise((r) => setTimeout(r, 45));
      return { output: { kind: "text", text: payload }, usage: { kind: "reported", totalTokens: 15 } };
    },
    { policy: { workspaceId: "g-fill", enabled: true, profileId: "p-mock", driverId: "mock", timeoutMs: 40 } },
  );
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      docId = await seedAndFindDoc(ops, fx.dir);
      const rev = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir }, producers: ["agent"] })) as {
        outcome: string;
        value: { nodesWritten: number };
      };
      assert.equal(rev.outcome, "rolled_back");
      assert.equal(rev.value.nodesWritten, 0);

      host.update({ permissions: [...host.current().permissions, "ai.use"] });
      scenario = "timeout";
      const to = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir }, producers: ["agent"] })) as {
        outcome: string;
        value: { nodesWritten: number };
      };
      assert.equal(to.outcome, "rolled_back");
      assert.equal(to.value.nodesWritten, 0);

      scenario = "unknown";
      const unk = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: fx.dir }, producers: ["agent"] })) as {
        value: { nodesWritten: number; problems: { message: string }[] };
      };
      assert.equal(unk.value.nodesWritten, 0);
      assert.ok(unk.value.problems.some((p) => p.message.includes("usage")));
      const services = (await ops.invoke("service.list", {})) as { items: unknown[] };
      assert.equal(services.items.length, 0);
    });
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});
