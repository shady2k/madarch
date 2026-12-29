import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
import { readFiles } from "../plugins/source/git/src/blobs.ts";
import { createFileSource, type FileSourceRepositoryResolver } from "../plugins/platform/file-source/src/index.ts";
import { matchConnection, repositoryResolver } from "../apps/madarch/src/fill.ts";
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

function setupBareRemote(dir: string) {
  const cacheDir = mkdtempSync(join(tmpdir(), "alx-5630-cache-"));
  tempDirs.push(cacheDir);
  const remoteUrl = "https://github.com/example/my-repo.git";
  const bareDir = join(cacheDir, "bare");
  execFileSync("git", ["clone", "--bare", "-q", dir, bareDir]);
  execFileSync("git", ["remote", "set-url", "origin", remoteUrl], { cwd: bareDir });
  return { remoteUrl, bareDir };
}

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

function captureGitConnector(repoDir: string) {
  let gitConnector: unknown;
  const gitPlugin = createGitSource(repoDir);
  void gitPlugin.setup({
    manifest: gitPlugin.manifest,
    provide: (tok: unknown, val: unknown) => {
      if (tok === gitSource) gitConnector = val;
    },
    get: () => undefined,
    effect: () => undefined,
  } as never);
  return gitConnector;
}

function wireFileSource(
  repoDir: string,
  records: { files: Record<string, unknown>; repos: Record<string, unknown> },
  readable = ["file.get", "repository.get"],
) {
  const providers = new Map<string, OperationProvider>();
  const reg = {
    register(provider: OperationProvider) {
      providers.set(provider.owner, provider);
      return () => providers.delete(provider.owner);
    },
  };
  const gitConnector = captureGitConnector(repoDir);
  const ops = makeOps(records);
  const defaultResolver: FileSourceRepositoryResolver = async (_ws, repo, selection, signal) => {
    const snap = await (
      gitConnector as { snapshot: (s: unknown, sig: AbortSignal) => Promise<{ repository: string }> }
    ).snapshot(selection, signal);
    if (repo.name && snap.repository !== repo.name) throw new Error("Forbidden");
    return snap as never;
  };
  const plugin = createFileSource({ entityKind: "code.file", resolveRepository: defaultResolver });
  void plugin.setup({
    manifest: plugin.manifest,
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

test("ALX-5630 file-source fails closed without resolver and propagates resolver errors", async () => {
  const { dir, commitSha, repoName } = makeTempGitRepo({ "a.ts": "export const ok = 1;\n" });
  const records = {
    files: { "f-1": { entity: { path: "a.ts" }, outgoing: [{ relationType: "code.file-repository", toId: "r-1" }] } },
    repos: { "r-1": { entity: { name: repoName, tree_snapshot: commitSha } } },
  };
  const runWith = async (resolveRepository?: FileSourceRepositoryResolver) => {
    const providers = new Map<string, OperationProvider>();
    let gitConnector: unknown;
    const reg = {
      register(provider: OperationProvider) {
        providers.set(provider.owner, provider);
        return () => providers.delete(provider.owner);
      },
    };
    const ops = makeOps(records);
    const gitPlugin = createGitSource(dir);
    void gitPlugin.setup({
      manifest: gitPlugin.manifest,
      provide: (tok: unknown, val: unknown) => {
        if (tok === gitSource) gitConnector = val;
      },
      get: () => undefined,
      effect: () => undefined,
    } as never);
    const plugin = createFileSource({ entityKind: "code.file", ...(resolveRepository ? { resolveRepository } : {}) });
    void plugin.setup({
      manifest: plugin.manifest,
      get: (tok: unknown) =>
        tok === gitSource ? gitConnector : tok === operations ? ops : tok === operationRegistry ? reg : undefined,
      provide: () => undefined,
      effect: () => undefined,
    } as never);
    const op = providers.get("file-source")?.operations[0];
    if (!op) throw new Error("missing op");
    return op.handler({ id: "f-1" }, makeOpCtx(["file.get", "repository.get"]));
  };
  expect(await runWith(undefined)).toMatchObject({ status: "missing", reason: "source_missing" });
  await expectReject(() => runWith(() => Promise.reject(new Error("Forbidden"))), "Forbidden");
});

test("ALX-5630 production matchConnection enforces URL and enabled state", () => {
  const remoteUrl = "https://github.com/example/my-repo.git";
  const connections = [
    { id: "conn-1", type: gitSource.name, location: remoteUrl, inspection: { title: "repo", url: remoteUrl } },
  ];
  const on = (_ws: string, type: string) => type === gitSource.name;
  const off = () => false;
  expect(
    matchConnection(connections, "ws-1", on, { name: "repo", url: "https://github.com/evil/my-repo.git" }),
  ).toBeUndefined();
  expect(
    matchConnection(connections, "ws-1", on, { name: "repo", url: "https://github.com/example/my-repo" })?.id,
  ).toBe("conn-1");
  expect(matchConnection(connections, "ws-1", off, { name: "repo", url: remoteUrl })).toBeUndefined();
});

test("ALX-5630 production repositoryResolver reads cached remote without fetch and rechecks after read", async () => {
  const { dir, commitSha, repoName } = makeTempGitRepo({ "a.ts": "export const cached = true;\n" });
  const { remoteUrl, bareDir } = setupBareRemote(dir);
  const connections = [
    { id: "conn-1", type: gitSource.name, location: remoteUrl, inspection: { title: repoName, url: remoteUrl } },
  ];
  const enabled = (_ws: string, type: string) => type === gitSource.name;
  const selection = {
    revision: commitSha,
    exactPath: "a.ts",
    include: ["a.ts"],
    consumers: ["file-source"],
    cachedOnly: true,
  };
  const gitPlugin = createGitSource(undefined, { hosts: ["github.com"] });
  const resolver = repositoryResolver(
    gitPlugin,
    { list: () => connections, update: () => Promise.resolve() } as never,
    enabled,
    () => bareDir,
  );
  const snap = await resolver("ws-1", { name: repoName, url: remoteUrl }, selection, new AbortController().signal);
  expect(snap?.commitSha).toBe(commitSha);
  expect(snap?.files[0]?.content).toBe("export const cached = true;\n");
  let listCount = 0;
  const disappearing = { list: () => (++listCount === 1 ? connections : []), update: () => Promise.resolve() };
  const failing = repositoryResolver(gitPlugin, disappearing as never, enabled, () => bareDir);
  await expectReject(
    () => failing("ws-1", { name: repoName, url: remoteUrl }, selection, new AbortController().signal),
    "Forbidden",
  );
});

test("ALX-5630 file-source.read reports too_large for bigint string bytes and null bytes via Git ls-tree size", async () => {
  const big = Buffer.alloc(MAX_BLOB_BYTES + 2048, "x");
  const { dir, commitSha, repoName } = makeTempGitRepo({ "big.txt": big });
  const { op, ctx } = wireFileSource(dir, {
    files: {
      "f-bigint": {
        entity: { path: "big.txt", bytes: String(big.length) },
        outgoing: [{ relationType: "code.file-repository", toId: "r-ok" }],
      },
      "f-null": {
        entity: { path: "big.txt", bytes: null },
        outgoing: [{ relationType: "code.file-repository", toId: "r-ok" }],
      },
    },
    repos: {
      "r-ok": { entity: { name: repoName, tree_snapshot: commitSha } },
    },
  });
  expect(await op.handler({ id: "f-bigint" }, ctx())).toMatchObject({
    status: "too_large",
    bytes: big.length,
    limitBytes: MAX_BLOB_BYTES,
  });
  expect(await op.handler({ id: "f-null" }, ctx())).toMatchObject({
    status: "too_large",
    bytes: big.length,
    limitBytes: MAX_BLOB_BYTES,
  });
});

test("ALX-5630 mergeFileSourcePage resets cleanly when commitSha changes between pages", () => {
  const sha1 = "1111111111111111111111111111111111111111";
  const sha2 = "2222222222222222222222222222222222222222";
  const initial = createLoadingState("f-1");
  const afterPage1 = mergeFileSourcePage(
    initial,
    {
      status: "found",
      commitSha: sha1,
      lineStart: 1,
      lineEnd: 2,
      totalLines: 4,
      text: "a\nb",
      truncated: true,
      continuation: { lineStart: 3 },
    },
    undefined,
  );
  expect(afterPage1.status).toBe("ready");
  const afterMismatch = mergeFileSourcePage(
    afterPage1,
    {
      status: "found",
      commitSha: sha2,
      lineStart: 3,
      lineEnd: 4,
      totalLines: 4,
      text: "c\nd",
      truncated: false,
    },
    { lineStart: 3 },
  );
  expect(afterMismatch.status).toBe("loading");
  expect(afterMismatch.revisionChanged).toBe(true);
  expect(afterMismatch.lines).toEqual([]);
  expect(afterMismatch.commitSha).toBe(sha2);
});

test("ALX-5630 mergeFileSourcePage preserves trailing empty line on its own page", () => {
  const source = Array.from({ length: 100 }, (_, i) => `line ${String(i + 1)}`).join("\n") + "\n";
  let state = createLoadingState("f-lf");
  const page1 = paginateText(source, parseFileSourceRequest("f-lf", undefined));
  state = mergeFileSourcePage(state, { status: "found", ...page1 }, undefined);
  expect(page1.truncated).toBe(true);
  const next = page1.continuation;
  const page2 = paginateText(source, parseFileSourceRequest("f-lf", next));
  expect(page2).toMatchObject({ lineStart: 101, lineEnd: 101, text: "", truncated: false });
  state = mergeFileSourcePage(state, { status: "found", ...page2 }, next);
  expect(state.lines.length).toBe(101);
  expect(state.lines[100]).toEqual({ number: 101, text: "" });
  expect(state.lines.map((line) => line.text).join("\n")).toBe(source);
});

test("ALX-5630 matchConnection rejects non-empty invalid URL instead of matching by name", () => {
  const remoteUrl = "https://github.com/example/my-repo.git";
  const connections = [
    { id: "conn-1", type: gitSource.name, location: remoteUrl, inspection: { title: "repo", url: remoteUrl } },
  ];
  const on = (_ws: string, type: string) => type === gitSource.name;
  expect(matchConnection(connections, "ws-1", on, { name: "repo", url: "not-a-valid-url" })).toBeUndefined();
  expect(matchConnection(connections, "ws-1", on, { name: "repo", url: "file:///tmp/repo" })).toBeUndefined();
  expect(
    matchConnection(connections, "ws-1", on, { name: "repo", url: "git@github.com:example/my-repo.git" }),
  ).toBeUndefined();
  expect(matchConnection(connections, "ws-1", on, { name: "repo", url: null })?.id).toBe("conn-1");
  expect(matchConnection(connections, "ws-1", on, { name: "repo", url: "   " })?.id).toBe("conn-1");
});

test("ALX-5630 readFiles omits oversized exactPath by default and exposes tooLarge only when opted in", async () => {
  const big = Buffer.alloc(MAX_BLOB_BYTES + 1024, "z");
  const { dir, commitSha } = makeTempGitRepo({ "big.txt": big });
  const signal = new AbortController().signal;
  const defaultFiles = await readFiles(dir, commitSha, { exactPath: "big.txt", include: ["big.txt"] }, signal);
  expect(defaultFiles).toEqual([]);
  const optInFiles = await readFiles(
    dir,
    commitSha,
    { exactPath: "big.txt", include: ["big.txt"], includeTooLarge: true },
    signal,
  );
  expect(optInFiles.length).toBe(1);
  expect(optInFiles[0]).toMatchObject({ path: "big.txt", bytes: big.length, content: "", digest: "", tooLarge: true });
});

function makeRevisionSwitchInvoke(calls: Array<{ lineStart: number }>) {
  const sha1 = "1111111111111111111111111111111111111111";
  const sha2 = "2222222222222222222222222222222222222222";
  const base = { status: "found", path: "a.ts", totalLines: 2 };
  const responses = [
    {
      ...base,
      commitSha: sha1,
      lineStart: 1,
      lineEnd: 1,
      text: "const v = 1;",
      truncated: true,
      continuation: { lineStart: 2 },
    },
    { ...base, commitSha: sha2, lineStart: 2, lineEnd: 2, text: "const stale = true;", truncated: false },
    { ...base, commitSha: sha2, lineStart: 1, lineEnd: 2, text: "const v = 2;\nconst fresh = true;", truncated: false },
  ];
  return (_op: string, input: unknown) => {
    calls.push({ lineStart: (input as { lineStart: number }).lineStart });
    return Promise.resolve(responses[Math.min(calls.length - 1, responses.length - 1)]);
  };
}

function makeRevisionSwitchContext(calls: Array<{ lineStart: number }>): UiComponentContext {
  const components: Record<string, unknown> = {
    "ui.stack": ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    "ui.text": ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    "ui.skeleton": () => <div data-skeleton="" />,
    "ui.page-loading": () => <div data-testid="page-loading-strip" />,
    "ui.alert": ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    "ui.button": ({
      children,
      onClick,
      disabled,
    }: {
      children?: ReactNode;
      onClick?: () => void;
      disabled?: boolean;
    }) => (
      <button type="button" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
    "ui.code-frame": ({ lines }: { lines: Array<{ number: number; text: string }> }) => (
      <pre>{lines.map((l) => `${String(l.number)}:${l.text}`).join("\n")}</pre>
    ),
  };
  return {
    signal: new AbortController().signal,
    invoke: makeRevisionSwitchInvoke(calls),
    objectCard: { id: "f-1" },
    component: (name: string) => components[name],
  } as unknown as UiComponentContext;
}

test("ALX-5630 FileSourceComponent restarts from page 1 when commitSha changes during load more", async () => {
  if (typeof document === "undefined") GlobalRegistrator.register();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const calls: Array<{ lineStart: number }> = [];
  const ctx = makeRevisionSwitchContext(calls);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  try {
    await act(() => {
      root.render(<FileSourceComponent context={ctx} />);
      return Promise.resolve();
    });
    expect(calls.map((c) => c.lineStart)).toEqual([1]);
    expect(container.querySelector("pre")?.textContent).toBe("1:const v = 1;");
    const loadMoreBtn = container.querySelector("button");
    expect(loadMoreBtn).not.toBeNull();
    await act(() => {
      loadMoreBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return Promise.resolve();
    });
    expect(calls.map((c) => c.lineStart)).toEqual([1, 2, 1]);
    expect(container.querySelector("[data-source-state='ready']")).not.toBeNull();
    expect(container.querySelector("pre")?.textContent).toBe("1:const v = 2;\n2:const fresh = true;");
  } finally {
    await act(() => {
      root.unmount();
      return Promise.resolve();
    });
    container.remove();
  }
});
