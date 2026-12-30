import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BIN = path.join(REPO_ROOT, ".tmp", "madarch");
const DEFAULT_NAME = "madarch";

interface InstallCliOptions {
  bin: string;
  dir: string;
  name: string;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function defaultInstallDir(): string {
  return process.env.MADARCH_INSTALL_DIR?.trim() || path.join(os.homedir(), ".local", "bin");
}

function createProgram(): Command {
  return new Command()
    .name("bun scripts/install-cli.ts")
    .description("Install a wrapper that executes the compiled madarch binary (never apps/madarch/src/main.ts).")
    .option(
      "--bin <path>",
      "Path to the compiled madarch binary (env: MADARCH_BIN)",
      process.env.MADARCH_BIN?.trim() || DEFAULT_BIN,
    )
    .option("--dir <path>", "Target directory for the wrapper (env: MADARCH_INSTALL_DIR)", defaultInstallDir())
    .option("--name <name>", "Installed command filename", DEFAULT_NAME)
    .addHelpText(
      "after",
      "\nExamples:\n  bun run install:cli\n  bun scripts/install-cli.ts --bin=/home/dev/kernel-v2-stand/.tmp/madarch --dir=/home/dev/.local/bin\n",
    );
}

function validateCommandName(name: string): string {
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    throw new Error(`Invalid command name: ${JSON.stringify(name)}`);
  }
  return name;
}

function validateCompiledBinary(binPath: string): string {
  const resolved = path.resolve(binPath);
  if (isSourceFilePath(resolved)) {
    throw new Error(
      `Refusing to install wrapper pointing to a source file (${resolved}). Build the compiled binary first with 'bun run build'.`,
    );
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`Compiled binary not found at ${resolved}. Run 'bun run build' first.`);
  }
  if (!stat.isFile()) {
    throw new Error(`Compiled binary path is not a regular file: ${resolved}`);
  }
  try {
    fs.accessSync(resolved, fs.constants.X_OK);
  } catch {
    throw new Error(`Compiled binary is not executable: ${resolved}`);
  }
  const realBin = fs.realpathSync(resolved);
  if (isSourceFilePath(realBin)) {
    throw new Error(
      `Refusing to install wrapper pointing to a source file (${realBin}). Build the compiled binary first with 'bun run build'.`,
    );
  }
  return realBin;
}

function isSourceFilePath(filePath: string): boolean {
  return /\.(?:[cm]?ts|[cm]?js|tsx|jsx)$/.test(filePath);
}

function realPathIfExists(filePath: string): string | undefined {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return undefined;
  }
}

function lstatIfExists(filePath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return undefined;
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    const statA = fs.statSync(a);
    const statB = fs.statSync(b);
    return statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return false;
  }
}

function assertNotSelfOverwrite(realBin: string, targetPath: string): void {
  const realDir = realPathIfExists(path.dirname(targetPath)) ?? path.dirname(targetPath);
  const realTargetPath = path.join(realDir, path.basename(targetPath));

  if (realBin === targetPath || realBin === realTargetPath) {
    throw new Error(
      `Refusing to overwrite compiled binary at ${realBin} with a wrapper at ${targetPath} (self-referencing loop).`,
    );
  }

  const targetLstat = lstatIfExists(targetPath);
  if (targetLstat && !targetLstat.isSymbolicLink() && sameFile(realBin, targetPath)) {
    throw new Error(`Refusing to overwrite compiled binary at ${realBin} with a wrapper at ${targetPath} (same file).`);
  }
}

function renderWrapper(binPath: string): string {
  const quoted = shellQuote(binPath);
  return `#!/bin/sh
# Installed by scripts/install-cli.ts — executes the compiled binary, not TypeScript sources.
BIN=${quoted}
if [ ! -x "$BIN" ]; then
  printf '%s\\n' "madarch: compiled binary not found or not executable at $BIN (run 'bun run build' and 'bun run install:cli')" >&2
  exit 127
fi
exec "$BIN" "$@"
`;
}

export function installCli(options: { binPath: string; installDir: string; name?: string }): string {
  const name = validateCommandName(options.name ?? DEFAULT_NAME);
  const realBin = validateCompiledBinary(options.binPath);
  const resolvedDir = path.resolve(options.installDir);
  const targetPath = path.join(resolvedDir, name);
  assertNotSelfOverwrite(realBin, targetPath);

  fs.mkdirSync(resolvedDir, { recursive: true });
  const tempPath = path.join(resolvedDir, `.${name}.tmp.${String(process.pid)}.${String(Date.now())}`);
  const content = renderWrapper(realBin);

  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o755 });
  try {
    fs.chmodSync(tempPath, 0o755);
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }

  return targetPath;
}

function main(): void {
  const program = createProgram();
  program.parse(process.argv);
  const opts = program.opts<InstallCliOptions>();
  const target = installCli({ binPath: opts.bin, installDir: opts.dir, name: opts.name });
  process.stdout.write(`Installed ${target} -> ${fs.realpathSync(path.resolve(opts.bin))}\n`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`install-cli: ${message}\n`);
    process.exit(1);
  }
}
