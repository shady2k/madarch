import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { add, CODE_EXTS, lineOf, loadTsOptions, readJson, walkFiles, type Violation } from "./scan.ts";
import { checkCss, checkJson, type Report } from "./ui-ownership-assets.ts";
import { collectOwnership } from "./ui-ownership-data.ts";
import { checkTracker, checkTrackerManifest, trackerScope } from "./ui-ownership-tracker.ts";
import { checkTs } from "./ui-ownership-ts.ts";
const scope = /^plugins\/(?:ui|view|page|interface|nav)\//;
const test = /(?:^|\/)(?:tests|__tests__)(?:\/|$)|\.(?:test|spec)\.[^.]+$/;
const extensions = new Set([...CODE_EXTS, ".css", ".json"]);
export async function runUiOwnership(root: string): Promise<Violation[]> {
  const files = walkFiles(root, extensions);
  const targets = files.filter(
    (file) =>
      (scope.test(file) ||
        (trackerScope(file) && (CODE_EXTS.has(path.extname(file)) || file.endsWith("/package.json")))) &&
      !test.test(file),
  );
  if (!targets.length) return [];
  const program = ts.createProgram(
    files.filter((file) => CODE_EXTS.has(path.extname(file))).map((file) => path.resolve(root, file)),
    { ...loadTsOptions(root), allowJs: true, noEmit: true },
  );
  const checker = program.getTypeChecker();
  const names = collectOwnership(program, root);
  const out: Violation[] = [];
  for (const file of names.missing) add(out, "ui-ownership/provider", file, 1, "Cannot extract entity metadata");
  for (const file of targets) await scanFile(root, file, program, checker, names, out);
  return out;
}
async function scanFile(
  root: string,
  file: string,
  program: ts.Program,
  checker: ts.TypeChecker,
  names: ReturnType<typeof collectOwnership>,
  out: Violation[],
): Promise<void> {
  const absolute = path.resolve(root, file);
  const seen = new Set<string>();
  const report: Report = (rule, line, value) => {
    const key = JSON.stringify([rule, line, value]);
    if (seen.has(key)) return;
    seen.add(key);
    add(out, "ui-ownership/" + rule, file, line, value);
  };
  try {
    if (CODE_EXTS.has(path.extname(file))) scanSource(root, file, program, checker, names, report);
    else if (file.endsWith(".json")) {
      if (scope.test(file)) checkJson(fs.readFileSync(absolute, "utf8"), names, report);
      if (trackerScope(file) && file.endsWith("/package.json")) checkTrackerManifest(file, readJson(absolute), report);
    } else await checkCss(fs.readFileSync(absolute, "utf8"), names, report);
  } catch (error) {
    report("parse", 1, error instanceof Error ? error.message : String(error));
  }
}
function scanSource(
  root: string,
  file: string,
  program: ts.Program,
  checker: ts.TypeChecker,
  names: ReturnType<typeof collectOwnership>,
  report: Report,
): void {
  const sf = program.getSourceFile(path.resolve(root, file));
  if (!sf) throw new Error("Missing source file");
  const errors = program.getSyntacticDiagnostics(sf);
  for (const error of errors)
    report("parse", lineOf(sf, error.start), ts.flattenDiagnosticMessageText(error.messageText, " "));
  if (errors.length) return;
  if (scope.test(file)) checkTs(sf, checker, names, report, file);
  if (trackerScope(file)) checkTracker(root, file, sf, program, report);
}
