import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function makeMdFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-md-"));
  const put = (r: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true });
    fs.writeFileSync(path.join(dir, r), c, "utf8");
  };
  put(
    "README.md",
    "---\ntitle: README\n---\n\nThe graph stores nodes. Readers search nodes. The store module implements the search requirement.\n",
  );
  put("src/store.ts", "export function search() { return []; }\n");
  put("docs/adr/adr-0001.md", "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nC.\n\n## Decision\nD.\n");
  put("docs/glossary.md", "# Glossary\n\n- **Graph**: Nodes.\n");
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "fx");
  return {
    dir,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
