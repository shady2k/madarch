import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, parseTs, walkFiles, type Violation } from "./scan.ts";

const HEADING_TAG = /^h[1-3]$/;
const HEADING_CLASS_NAME = /(?:heading|title|h[1-6])(?:cls|class|classname|classes)?$/i;
const HEADING_TYPOGRAPHY = /\btext-(?:h[1-6]|(?:\[(?:length:)?var\(|\((?:length:)?)(?:--fs-|--font-size-))/;
const FONT_SIZE_CLASS =
  /(?<![\w-])text-(?:\[(?:length:)?var\(--(?:fs|font-size)-[\w-]+(?:,[^\n\]]*)?\)\]|\((?:length:)?--(?:fs|font-size)-[\w-]+\))/g;

function headingTag(node: ts.Node): string | undefined {
  if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return undefined;
  return ts.isIdentifier(node.tagName) && HEADING_TAG.test(node.tagName.text) ? node.tagName.text : undefined;
}

function isHeadingClassDeclaration(node: ts.Node, source: ts.SourceFile): boolean {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    HEADING_CLASS_NAME.test(node.name.text.replaceAll("_", "")) &&
    node.initializer !== undefined &&
    HEADING_TYPOGRAPHY.test(node.initializer.getText(source))
  );
}

function checkPageHeadings(root: string, file: string, out: Violation[]): void {
  const source = parseTs(root, file);
  const report = (node: ts.Node, message: string) => {
    add(out, "ui-arch/no-handrolled-heading", file, lineOf(source, node.getStart(source)), message);
  };
  const visit = (node: ts.Node): void => {
    const tag = headingTag(node);
    if (tag) report(node, `Use ui.page-header or an approved UI Kit component instead of <${tag}>`);
    if (isHeadingClassDeclaration(node, source)) {
      report(node, "Keep heading typography in ui.page-header or an approved UI Kit component");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function checkFontSizeClasses(root: string, file: string, out: Violation[]): void {
  // Tailwind extracts candidates from source text, including constants, templates and CSS.
  const lines = fs.readFileSync(path.join(root, file), "utf8").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const [candidate] of line.matchAll(FONT_SIZE_CLASS)) {
      add(
        out,
        "ui-arch/no-arbitrary-font-size-token",
        file,
        index + 1,
        `Replace ${candidate} with a theme utility such as text-h2, text-body or text-small`,
      );
    }
  }
}

export function runUiTypography(root: string): Violation[] {
  const out: Violation[] = [];
  for (const directory of ["plugins", "packages"]) {
    const scope = path.join(root, directory);
    if (!fs.existsSync(scope)) continue;
    for (const relative of walkFiles(scope)) {
      const file = `${directory}/${relative}`;
      checkFontSizeClasses(root, file, out);
      if (file.startsWith("plugins/page/") && CODE_EXTS.has(path.extname(file))) {
        checkPageHeadings(root, file, out);
      }
    }
  }
  return out;
}
