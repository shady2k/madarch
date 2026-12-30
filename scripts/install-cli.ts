import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BIN = path.join(REPO_ROOT, ".tmp", "madarch");
const DEFAULT_NAME = "madarch";

interface InstallOptions {
  binPath: string;
  installDir: string;
  name: string;
  help: boolean;
}

const HELP_TEXT = `Usage: bun scripts/install-cli.ts [options]

Install a wrapper that executes the compiled madarch binary (never apps/madarch/src/main.ts).

Options:
  --bin <path>    Path to the compiled madarch binary (default: ${DEFAULT_BIN}, env: MADARCH_BIN)
  --dir <path>    Target directory for the wrapper (default: ~/.local/bin, env: MADARCH_INSTALL_DIR)
  --name <name>   Installed command filename (default: ${DEFAULT_NAME})
  -h, --help      Show this help message

Examples:
  bun run install:cli
  bun scripts/install-cli.ts --bin /home/dev/kernel-v2-stand/.tmp/madarch --dir /home/dev/.local/bin
`;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function defaultInstallDir(): string {
  return process.env.MADARCH_INSTALL_DIR?.trim() || path.join(os.homedir(), ".local", "bin");
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

function applyFlag(opts: InstallOptions, argv: string[], index: number): number {
  const arg = argv[index] ?? "";
  if (arg === "-h" || arg === "--help") {
    opts.help = true;
    return index;
  }
  if (arg === "--bin") {
    opts.binPath = requireValue(argv, index, arg);
    return index + 1;
  }
  if (arg === "--dir") {
    opts.installDir = requireValue(argv, index, arg);
    return index + 1;
  }
  if (arg === "--name") {
    opts.name = requireValue(argv, index, arg);
    return index + 1;
  }
  throw new Error(`Unknown option: ${arg}`);
}

function parseArgs(argv: string[]): InstallOptions {
  const opts: InstallOptions = {
    binPath: process.env.MADARCH_BIN?.trim() || DEFAULT_BIN,
    installDir: defaultInstallDir(),
    name: DEFAULT_NAME,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    i = applyFlag(opts, argv, i);
  }

  return opts;
}

function validateCommandName(name: string): string {
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    throw new Error(`Invalid command name: ${JSON.stringify(name)}`);
  }
  return name;
}

function validateCompiledBinary(binPath: string): string {
  const resolved = path.resolve(binPath);
  if (/\.(?:[cm]?ts|[cm]?js|tsx|jsx)$/.test(resolved)) {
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
  return resolved;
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
  const resolvedBin = validateCompiledBinary(options.binPath);
  const resolvedDir = path.resolve(options.installDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  const targetPath = path.join(resolvedDir, name);
  const tempPath = path.join(resolvedDir, `.${name}.tmp.${String(process.pid)}.${String(Date.now())}`);
  const content = renderWrapper(resolvedBin);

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
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }
  const target = installCli(opts);
  process.stdout.write(`Installed ${target} -> ${path.resolve(opts.binPath)}\n`);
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
