import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { CODE_EXTS, lineOf, loadTsOptions } from "./scan.ts";
import { operationFragments, operationRule } from "./strict-operation-syntax.ts";
import { previousBaseline, ratchet, readBaseline } from "./strict-typing-baseline.ts";
import { strictTypingRule } from "./strict-typing-syntax.ts";
import type { Violation } from "./scan.ts";
import type { Finding } from "./strict-typing-baseline.ts";

const MESSAGES = {
  "strict-typing/any": "Use a concrete TypeScript type, not any",
  "strict-typing/unknown": "Use a concrete type or validate raw input immediately with a schema",
  "strict-typing/double-cast": "Replace the double assertion through unknown with a checked conversion",
  "strict-typing/string-invoke": "Invoke a typed operation descriptor, not a string",
  "strict-typing/string-operation-filter": "Filter operation metadata, not the spelling of operation names",
};
type Rule = keyof typeof MESSAGES;

function codeFiles(root: string): string[] {
  const args = ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const names = execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return [...new Set(names.split("\0"))].filter((file) => isCodeFile(root, file)).sort();
}

function isCodeFile(root: string, file: string): boolean {
  return (
    CODE_EXTS.has(path.extname(file)) &&
    Boolean(fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile())
  );
}

function fragment(node: ts.Node, source: ts.SourceFile): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, source.languageVariant, node.getText(source));
  const tokens: string[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    tokens.push(scanner.getTokenText());
  }
  return JSON.stringify(tokens);
}

function anchor(node: ts.Node): ts.Node {
  let parent = node.parent;
  while (!ts.isSourceFile(parent)) {
    if (ts.isJSDoc(parent) || ts.isStatement(parent)) return parent;
    if (ts.isVariableDeclaration(parent) || ts.isPropertySignature(parent) || ts.isParameter(parent)) return parent;
    parent = parent.parent;
  }
  return node;
}

function fingerprint(node: ts.Node, source: ts.SourceFile): string {
  const context = anchor(node);
  const before = ts.createScanner(ts.ScriptTarget.Latest, true, source.languageVariant, source.text);
  before.resetTokenState(context.getStart(source));
  let offset = 0;
  const position = node.getStart(source);
  while (before.scan() !== ts.SyntaxKind.EndOfFileToken && before.getTokenStart() < position) offset += 1;
  return createHash("sha256")
    .update(JSON.stringify([fragment(context, source), offset]))
    .digest("hex")
    .slice(0, 24);
}

function scanSource(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  fragments: ReadonlySet<string>,
  root: string,
): Finding[] {
  const file = path.relative(root, source.fileName).split(path.sep).join("/");
  const findings: Finding[] = [];
  const visit = (node: ts.Node): void => {
    const rule = strictTypingRule(node, checker) ?? operationRule(node, checker, fragments);
    if (rule) findings.push(finding(node, source, rule, file));
    ts.forEachChild(node, visit);
    for (const doc of node.getChildren(source).filter(ts.isJSDoc)) visit(doc);
  };
  visit(source);
  return findings;
}

function finding(node: ts.Node, source: ts.SourceFile, rule: Rule, file: string): Finding {
  const line = lineOf(source, node.getStart(source));
  return { rule, file, line, message: MESSAGES[rule], key: `${file}\t${rule}\t${fingerprint(node, source)}` };
}

export function scanStrictTyping(root: string): Finding[] {
  const paths = codeFiles(root).map((file) => path.resolve(root, file));
  const options = { ...loadTsOptions(root), allowJs: true, noEmit: true };
  const program = ts.createProgram(paths, options);
  const checker = program.getTypeChecker();
  const sources = paths.map((file) => {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Cannot parse source file: ${file}`);
    return source;
  });
  const fragments = new Set<string>();
  for (const source of sources) operationFragments(source, fragments);
  return sources.flatMap((source) => scanSource(source, checker, fragments, root));
}

export function checkStrictTyping(root: string, base?: string): Violation[] {
  return ratchet(scanStrictTyping(root), readBaseline(root), previousBaseline(root, base));
}
