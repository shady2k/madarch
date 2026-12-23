import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderer, type RenderInput } from "../packages/contracts/renderer/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { rendererGrants, rendererPlugins } from "../apps/madarch/src/renderers.ts";
import { cliTest } from "./cli-timeout.ts";

const diagrams = [
  { format: "mermaid", source: "flowchart LR\nA-->B" },
  {
    format: "mermaid",
    erd: {
      entities: [{ id: "customer", label: "Customer", attributes: [{ name: "id", type: "int", key: ["pk"] }] }],
      relationships: [],
    },
  },
  {
    format: "mermaid",
    sequence: {
      participants: [
        { id: "one", label: "Client", href: "/client" },
        { id: "two", label: "Service" },
      ],
      steps: [{ id: "request", order: 1, from: "one", to: "two", label: "Request", href: "/operation/request" }],
    },
  },
] satisfies RenderInput[];

async function renderDiagrams(): Promise<void> {
  const kernel = createKernel({ plugins: rendererPlugins(), grants: rendererGrants });
  await kernel.start();
  try {
    const markers = [/>A<|>B</, /Customer/, /data-diagram-href="\/operation\/request"/];
    await kernel.use(renderer, async (registry) => {
      for (const [index, diagram] of diagrams.entries()) {
        const result = await registry.render(diagram);
        assert.equal(result.status, "ok", JSON.stringify(result.diagnostics));
        assert.match(result.svg ?? "", /<svg\b/);
        const marker = markers[index];
        assert.ok(marker);
        assert.match(result.svg ?? "", marker);
      }
    });
    console.log("Compiled Mermaid rendered flowchart, ERD and linked sequence");
  } finally {
    await kernel.stop();
  }
}

if (process.argv.includes("--render")) await renderDiagrams();
else
  cliTest("compiled Mermaid renders three diagram types outside the checkout with only the executable", () => {
    const dir = mkdtempSync(join(tmpdir(), "madarch-compiled-mermaid-"));
    const binary = join(dir, "mermaid-smoke");
    const workerEntry = "plugins/renderer/mermaid/src/engine.ts";
    try {
      const build = spawnSync(
        process.execPath,
        ["build", "--compile", fileURLToPath(import.meta.url), workerEntry, "--outfile", binary],
        { encoding: "utf8", timeout: 30_000 },
      );
      assert.equal(build.status, 0, build.stderr || String(build.error));
      assert.deepEqual(readdirSync(dir), ["mermaid-smoke"]);
      const result = spawnSync(binary, ["--render"], {
        cwd: dir,
        env: { PATH: dir },
        encoding: "utf8",
        timeout: 15_000,
      });
      assert.equal(result.status, 0, result.stderr || String(result.error));
      assert.match(result.stdout, /Compiled Mermaid rendered flowchart, ERD and linked sequence/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
