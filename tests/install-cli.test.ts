import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(import.meta.dir, "..", "scripts", "install-cli.ts");

function withTempDir(run: (tmp: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-install-cli-"));
  try {
    run(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function writeFakeBinary(dir: string, name = "madarch"): string {
  const binPath = path.join(dir, name);
  fs.writeFileSync(binPath, '#!/bin/sh\nprintf "args:%s\\n" "$*"\n', { mode: 0o755 });
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

test("install-cli installs executable wrapper pointing to compiled binary and forwards args", () => {
  withTempDir((tmp) => {
    const binDir = path.join(tmp, "bin-src");
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const fakeBin = writeFakeBinary(binDir);

    const install = spawnSync("bun", [SCRIPT, `--bin=${fakeBin}`, `--dir=${installDir}`], { encoding: "utf8" });
    expect(install.status).toBe(0);

    const wrapperPath = path.join(installDir, "madarch");
    const content = fs.readFileSync(wrapperPath, "utf8");
    expect(content).not.toContain("apps/madarch/src/main.ts");
    expect(content).toContain(fakeBin);
    expect(fs.statSync(wrapperPath).mode & 0o111).toBeGreaterThan(0);

    const run = spawnSync(wrapperPath, ["status", "--api-url", "http://127.0.0.1:7823"], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("args:status --api-url http://127.0.0.1:7823");
  });
});

test("install-cli replaces stale source-based wrapper atomically", () => {
  withTempDir((tmp) => {
    const binDir = path.join(tmp, "bin-src");
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(installDir, { recursive: true });
    const fakeBin = writeFakeBinary(binDir);

    const wrapperPath = path.join(installDir, "madarch");
    fs.writeFileSync(
      wrapperPath,
      '#!/bin/sh\nexec /run/current-system/sw/bin/bun /home/dev/kernel-v2-stand/apps/madarch/src/main.ts "$@"\n',
      { mode: 0o755 },
    );

    const install = spawnSync("bun", [SCRIPT, "--bin", fakeBin, "--dir", installDir], { encoding: "utf8" });
    expect(install.status).toBe(0);

    const content = fs.readFileSync(wrapperPath, "utf8");
    expect(content).not.toContain("apps/madarch/src/main.ts");
    expect(content).toContain(fakeBin);
  });
});

test("install-cli refuses to overwrite the compiled binary with a self-referencing wrapper", () => {
  withTempDir((tmp) => {
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(installDir, { recursive: true });
    const fakeBin = writeFakeBinary(installDir);
    const original = fs.readFileSync(fakeBin, "utf8");

    const install = spawnSync("bun", [SCRIPT, "--bin", fakeBin, "--dir", installDir], { encoding: "utf8" });
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("Refusing to overwrite compiled binary");
    expect(fs.readFileSync(fakeBin, "utf8")).toBe(original);
  });
});

test("install-cli refuses cyclic symlink and hardlink targets pointing to the compiled binary", () => {
  withTempDir((tmp) => {
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(installDir, { recursive: true });
    const fakeBin = writeFakeBinary(installDir);
    const original = fs.readFileSync(fakeBin, "utf8");

    const symBin = path.join(tmp, "madarch-link");
    fs.symlinkSync(fakeBin, symBin);
    const symInstall = spawnSync("bun", [SCRIPT, "--bin", symBin, "--dir", installDir], { encoding: "utf8" });
    expect(symInstall.status).toBe(1);
    expect(symInstall.stderr).toContain("self-referencing loop");
    expect(fs.readFileSync(fakeBin, "utf8")).toBe(original);

    const hardDir = path.join(tmp, "hard-bin");
    fs.mkdirSync(hardDir, { recursive: true });
    const hardBin = path.join(hardDir, "madarch");
    fs.linkSync(fakeBin, hardBin);
    const hardInstall = spawnSync("bun", [SCRIPT, "--bin", hardBin, "--dir", installDir], { encoding: "utf8" });
    expect(hardInstall.status).toBe(1);
    expect(hardInstall.stderr).toContain("same file");
    expect(fs.readFileSync(fakeBin, "utf8")).toBe(original);
  });
});

test("install-cli fails cleanly when compiled binary is missing and preserves existing wrapper", () => {
  withTempDir((tmp) => {
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(installDir, { recursive: true });
    const wrapperPath = path.join(installDir, "madarch");
    fs.writeFileSync(wrapperPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const missingBin = path.join(tmp, "does-not-exist");
    const install = spawnSync("bun", [SCRIPT, "--bin", missingBin, "--dir", installDir], { encoding: "utf8" });
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("Compiled binary not found");
    expect(fs.readFileSync(wrapperPath, "utf8")).toBe("#!/bin/sh\nexit 0\n");
  });
});

test("install-cli refuses to point wrapper at a TypeScript/JavaScript source entrypoint", () => {
  withTempDir((tmp) => {
    const sourcePath = path.join(tmp, "main.ts");
    fs.writeFileSync(sourcePath, "console.log('hi');\n", { mode: 0o755 });
    const installDir = path.join(tmp, "local-bin");

    const install = spawnSync("bun", [SCRIPT, "--bin", sourcePath, "--dir", installDir], { encoding: "utf8" });
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("Refusing to install wrapper pointing to a source file");

    const symSource = path.join(tmp, "madarch-link");
    fs.symlinkSync(sourcePath, symSource);
    const symInstall = spawnSync("bun", [SCRIPT, "--bin", symSource, "--dir", installDir], { encoding: "utf8" });
    expect(symInstall.status).toBe(1);
    expect(symInstall.stderr).toContain("Refusing to install wrapper pointing to a source file");
  });
});

test("install-cli writes canonical binary path when installing through a symlink chain over target", () => {
  withTempDir((tmp) => {
    const binDir = path.join(tmp, "bin-src");
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(installDir, { recursive: true });
    const realBin = writeFakeBinary(binDir);
    const targetPath = path.join(installDir, "madarch");
    fs.symlinkSync(realBin, targetPath);

    const chainLink = path.join(tmp, "madarch-chain");
    fs.symlinkSync(targetPath, chainLink);

    const install = spawnSync("bun", [SCRIPT, `--bin=${chainLink}`, `--dir=${installDir}`], { encoding: "utf8" });
    expect(install.status).toBe(0);

    const content = fs.readFileSync(targetPath, "utf8");
    expect(content).toContain(fs.realpathSync(realBin));
    expect(content).not.toContain(chainLink);

    const run = spawnSync(targetPath, ["status"], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("args:status");
  });
});

test("installed wrapper reports clear error when binary is later removed", () => {
  withTempDir((tmp) => {
    const binDir = path.join(tmp, "bin-src");
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const fakeBin = writeFakeBinary(binDir);

    const install = spawnSync("bun", [SCRIPT, "--bin", fakeBin, "--dir", installDir], { encoding: "utf8" });
    expect(install.status).toBe(0);

    fs.rmSync(fakeBin);
    const run = spawnSync(path.join(installDir, "madarch"), ["--help"], { encoding: "utf8" });
    expect(run.status).toBe(127);
    expect(run.stderr).toContain("compiled binary not found or not executable");
  });
});

test("install-cli rejects invalid command names containing path separators", () => {
  withTempDir((tmp) => {
    const binDir = path.join(tmp, "bin-src");
    const installDir = path.join(tmp, "local-bin");
    fs.mkdirSync(binDir, { recursive: true });
    const fakeBin = writeFakeBinary(binDir);

    const install = spawnSync("bun", [SCRIPT, "--bin", fakeBin, "--dir", installDir, "--name", "../evil"], {
      encoding: "utf8",
    });
    expect(install.status).toBe(1);
    expect(install.stderr).toContain("Invalid command name");
  });
});
