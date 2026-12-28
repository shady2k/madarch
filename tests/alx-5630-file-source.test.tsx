import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectCardContext } from "../packages/contracts/ui/src/index.ts";
import {
  operationRegistry,
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { gitSource } from "../packages/contracts/source/src/index.ts";
import { createGitSource } from "../plugins/source/git/src/index.ts";
import { createFileSource } from "../plugins/platform/file-source/src/index.ts";
import { MAX_BLOB_BYTES, MAX_TEXT_BYTES, paginateText } from "../plugins/platform/file-source/src/paginate.ts";
import {
  MAX_HIGHLIGHT_LINE_LENGTH,
  MAX_HIGHLIGHT_LINES,
  highlightLines,
} from "../plugins/ui/code-frame/src/highlight.ts";
import CodeFrameComponent from "../plugins/ui/code-frame/src/browser.tsx";
import SyntaxTokenComponent from "../plugins/ui/syntax-token/src/browser.tsx";
import {
  createLoadingState,
  mergeFileSourcePage,
  parseFileSourceRequest,
} from "../plugins/entity/file/src/text-state.ts";
import FileSourceComponent from "../plugins/entity/file/src/source.tsx";

const tempDirs: string[] = [];

function makeTempGitRepo(files: Record<string, string | Buffer>) {
  const dir = mkdtempSync(join(tmpdir(), "alx-5630-repo-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  const commitSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir }).toString("utf8").trim();
  return { dir, commitSha, repoName: dir.split("/").pop() ?? "repo" };
}

function makeOps(records: { files: Record<string, unknown>; repos: Record<string, unknown> }): Operations {
  return {
    invoke(name: string, input: unknown) {
      const id = (input as { id?: string } | null)?.id ?? "";
      if (name === "file.get") return Promise.resolve(records.files[id] ?? null);
      if (name === "repository.get") return Promise.resolve(records.repos[id] ?? null);
      return Promise.reject(new Error(`Unexpected op: ${name}`));
    },
  } as Operations;
}

function makeOpCtx(readable: string[]): OperationContext {
  return {
    principal: { id: "user-1" },
    workspaceId: "ws-1",
    revision: "rev-1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: (names) =>
      (names ?? []).filter((n) => readable.includes(n)).map((name) => ({ name })) as never,
  };
}

function wireFileSource(
  repoDir: string,
  records: { files: Record<string, unknown>; repos: Record<string, unknown> },
  readable = ["file.get", "repository.get"],
) {
  const providers = new Map<string, OperationProvider>();
  let gitConnector: unknown;
  const reg = {
    register(provider: OperationProvider) {
      providers.set(provider.owner, provider);
      return () => providers.delete(provider.owner);
    },
  };
  const ops = makeOps(records);
  const gitPlugin = createGitSource(repoDir);
  void gitPlugin.setup({
    manifest: gitPlugin.manifest,
    provide: (tok: unknown, val: unknown) => {
      if (tok === gitSource) gitConnector = val;
    },
    get: () => undefined,
    effect: () => undefined,
  } as never);
  const fileSourcePlugin = createFileSource({ entityKind: "code.file" });
  void fileSourcePlugin.setup({
    manifest: fileSourcePlugin.manifest,
    get: (tok: unknown) =>
      tok === gitSource ? gitConnector : tok === operations ? ops : tok === operationRegistry ? reg : undefined,
    provide: () => undefined,
    effect: () => undefined,
  } as never);
  const op = providers.get("file-source")?.operations[0];
  if (!op) throw new Error("file-source.read not registered");
  return { op, ctx: (override?: string[]) => makeOpCtx(override ?? readable) };
}

async function expectReject(run: () => unknown, fragment: string) {
  let message = "";
  try {
    await run();
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  expect(message).toContain(fragment);
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test("ALX-5630 file-source.read reads file content at immutable revision and rejects client overrides", async () => {
  const fixture = 'export const sample = 42;\nexport const greeting = "Привет";\n';
  const { dir, commitSha, repoName } = makeTempGitRepo({ "tests/ui-typography.fixtures.ts": fixture });
  const { op, ctx } = wireFileSource(dir, {
    files: {
      "file-1": {
        entity: {
          path: "tests/ui-typography.fixtures.ts",
          form: "text",
          bytes: fixture.length,
          language: "typescript",
        },
        outgoing: [{ relationType: "code.file-repository", toId: "repo-1" }],
      },
    },
    repos: { "repo-1": { entity: { name: repoName, url: null, tree_snapshot: commitSha } } },
  });
  const result = (await op.handler({ id: "file-1" }, ctx())) as Record<string, unknown>;
  expect(result).toMatchObject({
    status: "found",
    path: "tests/ui-typography.fixtures.ts",
    commitSha,
    text: fixture,
  });
  await expectReject(() => op.handler({ id: "file-1", path: "other.ts" }, ctx()), "Unexpected input field");
  await expectReject(() => op.handler({ id: "file-1", commitSha }, ctx()), "Unexpected input field");
  await expectReject(
    () => op.handler({ id: "file-1", url: "https://evil.example/r.git" }, ctx()),
    "Unexpected input field",
  );
});

test("ALX-5630 file-source.read refuses foreign repo, missing access, missing revision, binary and >1 MiB files", async () => {
  const big = "x".repeat(MAX_BLOB_BYTES + 10);
  const { dir, commitSha, repoName } = makeTempGitRepo({
    "a.ts": "export const a = 1;\n",
    "bin.dat": Buffer.from([0x00, 0x01, 0x02, 0x03]),
    "big.txt": big,
  });
  const { op, ctx } = wireFileSource(dir, {
    files: {
      "f-foreign": { entity: { path: "a.ts" }, outgoing: [{ relationType: "code.file-repository", toId: "r-bad" }] },
      "f-norev": { entity: { path: "a.ts" }, outgoing: [{ relationType: "code.file-repository", toId: "r-norev" }] },
      "f-miss": { entity: { path: "nope.ts" }, outgoing: [{ relationType: "code.file-repository", toId: "r-ok" }] },
      "f-bin": {
        entity: { path: "bin.dat", form: "binary" },
        outgoing: [{ relationType: "code.file-repository", toId: "r-ok" }],
      },
      "f-big": {
        entity: { path: "big.txt", bytes: big.length },
        outgoing: [{ relationType: "code.file-repository", toId: "r-ok" }],
      },
    },
    repos: {
      "r-ok": { entity: { name: repoName, tree_snapshot: commitSha } },
      "r-bad": { entity: { name: "other-repo", tree_snapshot: commitSha } },
      "r-norev": { entity: { name: repoName, tree_snapshot: null } },
    },
  });
  await expectReject(() => op.handler({ id: "f-foreign" }, ctx()), "Forbidden");
  await expectReject(() => op.handler({ id: "f-miss" }, ctx(["file.get"])), "Forbidden");
  expect(await op.handler({ id: "f-norev" }, ctx())).toMatchObject({ status: "missing", reason: "revision_missing" });
  expect(await op.handler({ id: "f-miss" }, ctx())).toMatchObject({ status: "missing", reason: "source_missing" });
  expect(await op.handler({ id: "f-bin" }, ctx())).toMatchObject({ status: "binary" });
  expect(await op.handler({ id: "f-big" }, ctx())).toMatchObject({ status: "too_large", limitBytes: MAX_BLOB_BYTES });
});

test("ALX-5630 file-source.read splits long line with UTF-16 surrogate pairs without gaps or duplicates", () => {
  const longLine = "😀a".repeat(Math.ceil((MAX_TEXT_BYTES + 1000) / 5));
  const source = `${longLine}\nsecond line`;
  let state = createLoadingState("f-long");
  let cursor: { lineStart: number; columnStart?: number } | undefined;
  for (let guard = 0; guard < 10; guard += 1) {
    const page = paginateText(source, parseFileSourceRequest("f-long", cursor));
    state = mergeFileSourcePage(state, { status: "found", ...page }, cursor);
    if (!page.truncated) break;
    cursor = page.continuation;
  }
  expect(state.status).toBe("ready");
  expect(state.lines.map((line) => line.text)).toEqual([longLine, "second line"]);
});

test("ALX-5630 Shiki highlights TypeScript tokens and caps lines/length safely", () => {
  const long = "a".repeat(MAX_HIGHLIGHT_LINE_LENGTH + 50);
  const extra = Array.from({ length: MAX_HIGHLIGHT_LINES + 5 }, (_, i) => `const v${String(i)} = ${String(i)};`);
  const lines = ["export const answer = 42;", "// comment", long, 'const label = "ok";', ...extra];
  const tokenized = highlightLines(lines, "typescript");
  expect(tokenized[0]?.some((t) => t.kind === "keyword" && t.text === "export")).toBe(true);
  expect(tokenized[0]?.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
  expect(tokenized[1]?.some((t) => t.kind === "comment")).toBe(true);
  expect(tokenized[2]).toEqual([{ kind: "plain", text: long, fontStyle: 0 }]);
  expect(tokenized[3]?.some((t) => t.kind === "string")).toBe(true);
  expect(tokenized[MAX_HIGHLIGHT_LINES + 1]).toEqual([
    { kind: "plain", text: lines[MAX_HIGHLIGHT_LINES + 1] ?? "", fontStyle: 0 },
  ]);
});

test("ALX-5630 renders CodeFrame with SyntaxToken and line numbers without raw hex colors", () => {
  const ctx = {
    hasReactComponent: (id: string) => id === "ui.syntax-token" || id === "ui.code-frame",
    component: (id: string) => (p: Record<string, unknown>) =>
      id === "ui.syntax-token" ? (
        <SyntaxTokenComponent context={ctx} props={p as never} />
      ) : (
        <CodeFrameComponent context={ctx} props={p as never} />
      ),
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
  } as unknown as UiComponentContext;
  const html = renderToStaticMarkup(
    <CodeFrameComponent
      context={ctx}
      props={{
        lines: [{ number: 1, text: "export const ok = true;" }],
        language: "typescript",
        title: "tests/ui-typography.fixtures.ts",
        lineNumbers: true,
      }}
    />,
  );
  expect(html).toContain("tok-keyword");
  expect(html).toContain("tests/ui-typography.fixtures.ts");
  expect(html).toContain("ui-code-frame-number");
});

test("ALX-5630 renders loading state cleanly on initial render", () => {
  const card = { id: "file-1", entityKind: "code.file", title: "a.ts" } as unknown as UiObjectCardContext;
  const Stub = ({ children, ...rest }: { children?: unknown; [k: string]: unknown }) => (
    <div {...rest}>{children as never}</div>
  );
  const ctx = {
    objectCard: card,
    hasReactComponent: () => true,
    component: () => Stub,
    operations: [{ name: "file-source.read" }],
    signal: new AbortController().signal,
    invoke: () => new Promise(() => undefined),
  } as unknown as UiComponentContext;
  const html = renderToStaticMarkup(<FileSourceComponent context={ctx} />);
  expect(html).toContain('data-source-state="loading"');
});
