import fs from "node:fs";
import path from "node:path";
import {
  compileDomainPack,
  parseDomainPackYaml,
  verifyDomainPackArtifact,
} from "../packages/entity-runtime/src/index.ts";

function usage(): never {
  console.error("Usage: bun scripts/compile-domain-pack.ts <pack.yaml> <pack.artifact.json> [--check]");
  process.exit(2);
}

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const positional = args.filter((arg) => arg !== "--check");
if (positional.length !== 2) usage();

const [yamlPath, outPath] = positional as [string, string];
const yamlSource = fs.readFileSync(yamlPath, "utf8");
const spec = parseDomainPackYaml(yamlSource);
const compiled = compileDomainPack(spec);
const serialized = `${JSON.stringify(compiled, null, 2)}\n`;

if (checkOnly) {
  const existingRaw = fs.readFileSync(outPath, "utf8");
  const existing = verifyDomainPackArtifact(JSON.parse(existingRaw) as unknown);
  if (existing.digest !== compiled.digest) {
    console.error(
      `Domain pack artifact out of date: ${outPath} (expected ${compiled.digest}, found ${existing.digest})`,
    );
    process.exit(1);
  }
  console.log(`Domain pack artifact verified: ${compiled.id}@${compiled.version} (${compiled.digest})`);
} else {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, serialized, "utf8");
  console.log(`Compiled domain pack artifact: ${compiled.id}@${compiled.version} -> ${outPath} (${compiled.digest})`);
}
