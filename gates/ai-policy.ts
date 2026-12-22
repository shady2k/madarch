import ts from "typescript";
import { checkEventSecret, checkExtractor, checkTurnBan, keyText } from "./ai-syntax-rules.ts";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const CA = "packages/contracts/ai";
const SA = "plugins/storage/ai";
const PA = "plugins/platform/ai";
const RS = "packages/ai-run-support";
const ACP = "plugins/ai/acp";
const RS_S =
  "mergeOut,resolveBudget,resolvePolicyAndDriver,settle,createDispatcher,redactValue,ObsCfg,createUsageTracker";
const CA_S =
  "AiBudget,AiTool,RunPrincipal,AiUsageStatus,AiUsageMode,AiUsageSample,AiUsage,AiRunOutcome,AiEventKind,AiAuditReceipt,AiRunEvent,AiRunObserver,AiRunResult,AiErrorCode,AiError,AiToolExecutor,AiToolGateway,AiOpenInput,AiProviderSession,AiSession,Ai,AiProviderOpenInput,AiProvider,AiPolicy,AiReserveInput,AiReserveResult,AiSettleInput,AiStore,aiStore,aiFor,aiProvider";
export const AI_APP_INT = `${CA},${SA},${PA},${ACP}`;
export const isAppBuiltinOk = (dir: string, file: string, spec: string): boolean =>
  dir !== "apps/madarch" ||
  ((spec !== "node:fs" || file === "apps/madarch/src/cli-profile.ts") &&
    (spec !== "node:child_process" || file === "apps/madarch/src/start-flow.ts"));
export const isAcpBuiltinAllowed = (file: string, spec: string): boolean =>
  file === `${ACP}/src/process.ts` && (spec === "node:child_process" || spec === "node:stream");
export function aiPluginSpecs(api: string, cs: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  const acpDeps = { "@agentclientprotocol/sdk": "2.15.0", "@modelcontextprotocol/server": "2.6.0", zod: "4.6.7" };
  return [
    [CA, "@madarch/contract-ai", CA_S, api, {}, typeOnly],
    [SA, "@madarch/plugin-ai-storage", "createPostgresAiStorage,createMemoryAiStorage", `${api},${cs},${CA}`, {}],
    [RS, "@madarch/ai-run-support", RS_S, CA, {}],
    [PA, "@madarch/plugin-ai", "createAiPlatform", `${api},${CA},${RS}`, {}],
    [
      ACP,
      "@madarch/plugin-ai-acp",
      "AcpProfile,DEFAULT_ACP_DRIVER_ID,createAcpProvider",
      `${api},${CA},${RS}`,
      acpDeps,
    ],
  ] as const;
}
const AI_SDKS = new Set([
  "openai",
  "@anthropic-ai/sdk",
  "@google/genai",
  "@agentclientprotocol/sdk",
  "@modelcontextprotocol/sdk",
]);
const NET_MODS = new Set([
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dgram",
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dgram",
  "undici",
]);
const NET_GLOBALS = new Set(["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]);
const AGENT_AMBIENT = new Set([
  "globalThis",
  "global",
  "Bun",
  "Deno",
  "Worker",
  "SharedWorker",
  "eval",
  "Function",
  "AsyncFunction",
  "navigator",
]);
const RAW_AI_TOKEN = /^ai\.(?:use\.[^\s]+|provider\.[^\s]+|store)$/;
const ACP_BANNED = new Set([
  "@madarch/contract-storage",
  "@madarch/contract-graph",
  "@madarch/contract-operation-receipt",
  "node:fs",
]);
const RS_BANNED = new Set([
  "@madarch/contract-operations",
  "@madarch/contract-operation-receipt",
  "@madarch/contract-storage",
  "@madarch/contract-graph",
  "@madarch/plugin-api",
  "node:fs",
  "node:child_process",
]);
const isNetOk = (f: string) =>
  f === "apps/madarch/src/client.ts" ||
  f.startsWith("plugins/interface/web/") ||
  f.startsWith("plugins/platform/network/") ||
  f.startsWith("plugins/platform/marketplace/");
const isAiSurface = (f: string) =>
  f.startsWith(`${CA}/`) ||
  f.startsWith(`${RS}/`) ||
  f.startsWith(`${PA}/`) ||
  f.startsWith("plugins/ai/") ||
  f === "apps/madarch/src/ai.ts";
const pkgOf = (s: string) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : (s.split("/")[0] ?? s));
const modSpec = (n: ts.Node) =>
  (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)
    ? n.moduleSpecifier.text
    : undefined;
const bannedFor = (file: string, spec: string, pkg: string) =>
  file.startsWith(`${ACP}/`) && (ACP_BANNED.has(spec) || pkg === "pg")
    ? "G1/acp-operations-only"
    : file.startsWith(`${RS}/`) && (RS_BANNED.has(spec) || pkg === "pg")
      ? "G1/ai-support-boundary"
      : undefined;
const disallowedMcp = (file: string, pkg: string) =>
  pkg === "@modelcontextprotocol/server" && !file.startsWith(`${ACP}/`) && !file.startsWith("plugins/interface/mcp/");
function checkAiPkg(file: string, line: number, spec: string, pkg: string, out: Violation[]) {
  if (pkg === "openai" || spec.includes("openai-compatible")) S.add(out, "G1/no-openai-driver", file, line, spec);
  if (!file.startsWith(`${ACP}/`) && AI_SDKS.has(pkg)) S.add(out, "G1/ai-sdk-outside-driver", file, line, pkg);
  if (disallowedMcp(file, pkg)) S.add(out, "G1/mcp-sdk-outside-transport", file, line, pkg);
  const rule = bannedFor(file, spec, pkg);
  if (rule) S.add(out, rule, file, line, spec);
}
function checkAiImport(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  const spec = modSpec(node);
  if (!spec) return;
  const [line, pkg] = [S.lineOf(sf, node.getStart(sf)), pkgOf(spec)];
  checkAiPkg(file, line, spec, pkg, out);
  if (!isNetOk(file) && (NET_MODS.has(spec) || NET_MODS.has(pkg)))
    S.add(out, "G1/direct-network-transport", file, line, spec);
}
function checkDirectNetwork(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!ts.isIdentifier(node)) return;
  const line = S.lineOf(sf, node.getStart(sf));
  if (!isNetOk(file) && NET_GLOBALS.has(node.text)) S.add(out, "G1/direct-network-transport", file, line, node.text);
  if (file.startsWith("plugins/fill/agent/") && AGENT_AMBIENT.has(node.text))
    S.add(out, "G1/direct-network-transport", file, line, node.text);
}
const rawAiName = (p: ts.PropertyAssignment) =>
  keyText(p.name) === "name" && ts.isStringLiteralLike(p.initializer) && RAW_AI_TOKEN.test(p.initializer.text)
    ? p.initializer.text
    : undefined;
function isRawAiTokenLiteral(node: ts.ObjectLiteralExpression): string | undefined {
  let [nameVal, hasVersion] = [undefined as string | undefined, false];
  for (const p of node.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    nameVal ??= rawAiName(p);
    if (keyText(p.name) === "version") hasVersion = true;
  }
  return nameVal && hasVersion ? nameVal : undefined;
}
export function checkAiBoundary(root: string, files: readonly string[]): Violation[] {
  const out: Violation[] = [];
  for (const file of files) {
    if (!/^(apps|packages|plugins)\//.test(file)) continue;
    if (file.startsWith("plugins/ai/") && !file.startsWith(`${ACP}/`))
      S.add(out, file.includes("openai-compatible") ? "G1/no-openai-driver" : "G1/single-ai-provider", file, 1, file);
    const [sf, inContract, aiSurface] = [S.parseTs(root, file), file.startsWith(`${CA}/`), isAiSurface(file)];
    const visit = (node: ts.Node): void => {
      checkTurnBan(file, sf, node, aiSurface, out);
      if (ts.isTypeNode(node)) {
        ts.forEachChild(node, visit);
        return;
      }
      checkExtractor(file, sf, node, out);
      checkAiImport(file, sf, node, out);
      checkDirectNetwork(file, sf, node, out);
      checkEventSecret(file, sf, node, aiSurface, out);
      if (!inContract && ts.isObjectLiteralExpression(node)) {
        const raw = isRawAiTokenLiteral(node);
        if (raw) S.add(out, "G2/no-ai-token-copy", file, S.lineOf(sf, node.getStart(sf)), raw);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}
