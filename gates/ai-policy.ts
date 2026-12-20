import ts from "typescript";
import * as S from "./scan.ts";
import type { Violation } from "./scan.ts";

const CA = "packages/contracts/ai";
const SA = "plugins/storage/ai";
const PA = "plugins/platform/ai";
const OA = "plugins/ai/openai-compatible";

const CA_S =
  "AiBudget,AiTool,AiTurnInput,AiTurnOutput,AiUsage,AiTurnResult,AiError,AiOpenInput,AiSession,Ai,AiProviderOpenInput,AiProviderSession,AiProvider,AiPolicy,AiReserveInput,AiReserveResult,AiSettleInput,AiStore,aiStore,aiFor,aiProvider";

export const AI_APP_INT = `${CA},${SA},${PA},${OA}`;

export const isAppBuiltinOk = (dir: string, file: string, spec: string): boolean =>
  dir !== "apps/madarch" ||
  (spec !== "node:fs" && (spec !== "node:child_process" || file === "apps/madarch/src/start-flow.ts"));

export function aiPluginSpecs(api: string, cs: string, typeOnly: Readonly<{ typeOnlyInternal: boolean }>) {
  return [
    [CA, "@madarch/contract-ai", CA_S, api, {}, typeOnly],
    [SA, "@madarch/plugin-ai-storage", "createPostgresAiStorage,createMemoryAiStorage", `${api},${cs},${CA}`, {}],
    [PA, "@madarch/plugin-ai", "createAiPlatform", `${api},${CA}`, {}],
    [
      OA,
      "@madarch/plugin-ai-openai-compatible",
      "OpenAiProfile,DEFAULT_OPENAI_DRIVER_ID,createOpenAiCompatible",
      `${api},${CA}`,
      { openai: "7.80.0" },
    ],
  ] as const;
}

const AI_SDKS = new Set(["openai", "@anthropic-ai/sdk", "@google/genai", "@agentclientprotocol/sdk"]);
const NETWORK_MODULES = new Set([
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
const NETWORK_GLOBALS = new Set(["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]);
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

const isNetworkAllowed = (file: string): boolean =>
  file.startsWith("plugins/ai/") ||
  file.startsWith("plugins/interface/web/") ||
  file.startsWith("plugins/platform/network/") ||
  file.startsWith("plugins/platform/marketplace/") ||
  file === "plugins/renderer/mermaid/src/dom-init.ts";

const pkgNameOf = (spec: string): string =>
  spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : (spec.split("/")[0] ?? spec);

function moduleSpec(node: ts.Node): string | undefined {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) return undefined;
  return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
}

function checkAiImport(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  const spec = moduleSpec(node);
  if (!spec) return;
  const pkg = pkgNameOf(spec);
  if (!file.startsWith("plugins/ai/") && AI_SDKS.has(pkg))
    S.add(out, "G1/ai-sdk-outside-driver", file, S.lineOf(sf, node.getStart(sf)), pkg);
  if (!isNetworkAllowed(file) && (NETWORK_MODULES.has(spec) || NETWORK_MODULES.has(pkg)))
    S.add(out, "G1/direct-network-transport", file, S.lineOf(sf, node.getStart(sf)), spec);
}

function checkDirectNetwork(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!ts.isIdentifier(node)) return;
  const line = S.lineOf(sf, node.getStart(sf));
  if (!isNetworkAllowed(file) && NETWORK_GLOBALS.has(node.text))
    S.add(out, "G1/direct-network-transport", file, line, node.text);
  if (file.startsWith("plugins/fill/agent/") && AGENT_AMBIENT.has(node.text))
    S.add(out, "G1/direct-network-transport", file, line, node.text);
}

const propKey = (prop: ts.PropertyAssignment): string | undefined =>
  ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined;

const rawAiName = (prop: ts.PropertyAssignment): string | undefined =>
  propKey(prop) === "name" && ts.isStringLiteralLike(prop.initializer) && RAW_AI_TOKEN.test(prop.initializer.text)
    ? prop.initializer.text
    : undefined;

function isRawAiTokenLiteral(node: ts.ObjectLiteralExpression): string | undefined {
  let nameVal: string | undefined;
  let hasVersion = false;
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    nameVal ??= rawAiName(prop);
    if (propKey(prop) === "version") hasVersion = true;
  }
  return nameVal && hasVersion ? nameVal : undefined;
}

const SCHEMA_KEYS = new Set([
  "parameters",
  "properties",
  "required",
  "additionalProperties",
  "$schema",
  "anyOf",
  "inputSchema",
  "tools",
]);
function checkExtractor(file: string, sf: ts.SourceFile, node: ts.Node, out: Violation[]): void {
  if (!file.startsWith("plugins/fill/agent/")) return;
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
  const name = node.name;
  const key = ts.isComputedPropertyName(name) ? name.expression : name;
  if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && SCHEMA_KEYS.has(key.text))
    S.add(out, "G2/agent-tool-schema", file, S.lineOf(sf, node.getStart(sf)), key.text);
}

export function checkAiBoundary(root: string, files: readonly string[]): Violation[] {
  const out: Violation[] = [];
  for (const file of files) {
    if (!/^(apps|packages|plugins)\//.test(file)) continue;
    const sf = S.parseTs(root, file);
    const inContract = file.startsWith(`${CA}/`);
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      checkExtractor(file, sf, node, out);
      checkAiImport(file, sf, node, out);
      checkDirectNetwork(file, sf, node, out);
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
