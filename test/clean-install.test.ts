import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { fillPlanView } from '../src/knowledge/fill-plan.js';
import { fillTargets } from '../src/knowledge/fill-targets.js';
import { checkProductTemplates } from '../src/graph/template-check.js';
import { readFolderTemplates } from './page-templates-fixture.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { prepareStoreAcceptanceFixture } from '../scripts/clean-install-fixture.js';
import { planManifestFill } from '../src/plugin/fill-declarations.js';
import { createPluginTurnStage, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { spawnSync } from 'node:child_process';

const scratch = mkdtempSync(join(tmpdir(), 'madarch-clean-install-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function run(command: string, args: string[], env: Record<string, string | undefined> = {}) {
  return spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, ...env } });
}

describe('clean install platform contracts', () => {
  test('the everything starter can plan all kinds and individual plugin fills', () => {
    const product = join(scratch, 'starter-plan');
    mkdirSync(product);
    seedStarterSet(product, 'everything');
    const read = readKinds(product);
    if (!read.present) throw new Error(`${product}/madarch/catalog.yaml:1: no starter manifest`);
    const { manifest } = read;
    const allKinds = [...manifest.kinds.keys()];
    const planFor = (requested: readonly string[], pluginsOnly: boolean) => {
      const targets = fillTargets(manifest, requested, pluginsOnly);
      if (!targets.ok) throw new Error(targets.message);
      return fillPlanView(manifest, product, targets.targets.order, requested, targets.targets.entries, pluginsOnly);
    };
    const full = planFor(allKinds, false);
    expect(full.errors).toEqual([]);
    expect(full.needsAgent.some((need) => need.kind === 'idea')).toBe(true);

    const plugins = planFor(allKinds, true);
    expect(plugins.errors).toEqual([]);
    expect(plugins.units.length).toBeGreaterThan(0);
    expect(plugins.units.filter((unit) => manifest.plugins?.get(unit.plugin)?.declaration?.agent !== undefined)).toEqual([]);
    expect(plugins.needsAgent.some((need) => need.kind === 'idea')).toBe(true);
    for (const kind of allKinds) {
      // Planning a lone blob also needs its source kind (madarch-64o5.184).
      if (kind !== 'code.blob') expect(planFor([kind], true).errors).toEqual([]);
    }
  });

  test('the plugin-free store fixture keeps the kinds and bindings a fill reads, and no plugin', async () => {
    const product = join(scratch, 'store-fixture');
    mkdirSync(product);
    seedStarterSet(product, 'everything');
    const folderTemplates = readFolderTemplates(product);
    expect(checkProductTemplates(folderTemplates.files, folderTemplates.bodies, folderTemplates.findings)).toEqual([]);
    prepareStoreAcceptanceFixture(product);
    const read = readKinds(product);
    expect(read.present).toBe(true);
    if (!read.present) throw new Error(`${product}/madarch/catalog.yaml:1: no fixture manifest`);
    expect(read.manifest.findings).toEqual([]);
    const rewritten = readFolderTemplates(product);
    const findings = checkProductTemplates(rewritten.files, rewritten.bodies, rewritten.findings, read.manifest);
    // The repository is a relation of the code file since e3772a4ff, and the reduced catalogue declares it: the
    // template resolves its `codeFileRepository` relation instead of naming a field the schema lacks.
    expect(findings.filter((finding) => finding.file === 'templates/code-file.yaml')).toEqual([]);
    expect(readFileSync(join(product, 'templates/code-file.yaml'), 'utf8')).toContain('codeFileRepository');
    // A fill of this product read the store's repositories, their trees and their history: the engine names those
    // kinds through these roles (0039), and a manifest that drops them refuses the fill (madarch-64o5.74).
    expect([...read.manifest.kinds.keys()].sort()).toEqual(['code.author', 'code.commit', 'code.directory', 'code.file', 'code.repository', 'product-profile']);
    expect([...(read.manifest.semanticBindings?.keys() ?? [])].sort()).toEqual(['author', 'commit', 'development.file', 'directory', 'file', 'repository', 'source']);
    expect(read.manifest.plugins?.size ?? 0).toBe(0);
    // The fixture declares nothing for a plugin to fill: every kept field is a person's write, so the plan names no
    // error and leaves no field silently unfilled, and the plugin turn plans 0 units with its own coverage
    // (madarch-64o5.74). A fill of this product therefore completes `succeeded` with nothing to fill.
    const plan = planManifestFill(read.manifest, product);
    expect(plan.errors).toEqual([]);
    expect(plan.skipped).toEqual([]);
    const stage = createPluginTurnStage({
      manifest: read.manifest, productFolder: product, locks: new Map(),
      // The plan reads the product's profile first. The fixture declares no pin and no applicability mark of its own, and
      // this check names that answer rather than opening a store for it.
      snapshots: { pins: async () => [] }, owner: { transaction: async () => [] },
    } as unknown as PluginTurnWiring);
    const planned = await stage.plan(undefined as never);
    expect(planned.units).toEqual([]);
    expect(planned.coverage).toBe('nothing-found');
  });

  test('Linux installer has no system OpenSSL prerequisite', () => {
    const installer = readFileSync('scripts/install.sh', 'utf8');
    expect(installer).not.toContain('OpenSSL 3');
    expect(installer).not.toContain('libssl.so.3');
  });

  test('Windows x64 package uses the exe artifact and wrapper selects the Windows package', () => {
    const bin = join(scratch, 'madarch-windows-x64.exe');
    const out = join(scratch, 'packages-windows');
    writeFileSync(bin, 'fixture binary');
    const made = run('bun', ['scripts/build-npm-package.ts', '--version', '1.2.3', '--os', 'win32', '--arch', 'x64', '--packages-dir', out, '--binary', bin]);
    expect(made.status).toBe(0);
    const platform = JSON.parse(readFileSync(join(out, '@madarch-win32-x64', 'package.json'), 'utf8')) as { name: string; main: string; os: string[]; cpu: string[] };
    expect(platform).toMatchObject({ name: '@madarch/win32-x64', main: 'bin/madarch.exe', os: ['win32'], cpu: ['x64'] });

    const wrapped = run('bun', ['scripts/build-npm-package.ts', '--version', '1.2.3', '--wrapper', '--packages-dir', out]);
    expect(wrapped.status).toBe(0);
    const wrapper = readFileSync(join(out, 'madarch', 'bin', 'madarch.js'), 'utf8');
    const wrapperPackage = JSON.parse(readFileSync(join(out, 'madarch', 'package.json'), 'utf8')) as { optionalDependencies: Record<string, string> };
    expect(wrapper).toContain("win32: 'win32'");
    expect(wrapper).toContain('Windows arm64');
    expect(wrapper).not.toContain('OpenSSL 3');
    expect(wrapper).not.toContain('LD_LIBRARY_PATH');
    expect(wrapperPackage.optionalDependencies['@madarch/win32-x64']).toBe('1.2.3');

    const linuxBin = join(scratch, 'madarch-linux-x64');
    const linuxOut = join(scratch, 'packages-linux');
    writeFileSync(linuxBin, 'fixture binary');
    const linuxMade = run('bun', ['scripts/build-npm-package.ts', '--version', '1.2.3', '--os', 'linux', '--arch', 'x64', '--packages-dir', linuxOut, '--binary', linuxBin]);
    expect(linuxMade.status).toBe(0);
    const { mode } = statSync(join(linuxOut, '@madarch-linux-x64', 'bin', 'madarch'));
    expect(mode & 0o111).toBe(0o111);
  });

  test('Windows arm64 is refused by name in both binary and npm package builders', () => {
    const binary = run('bun', ['scripts/build-binary.ts', '--version', '1.2.3', '--os', 'windows', '--arch', 'arm64']);
    expect(binary.status).toBe(2);
    expect(binary.stderr).toContain('Windows arm64');
    const pkg = run('bun', ['scripts/build-npm-package.ts', '--version', '1.2.3', '--os', 'win32', '--arch', 'arm64', '--packages-dir', join(scratch, 'unsupported')]);
    expect(pkg.status).toBe(2);
    expect(pkg.stderr).toContain('Windows arm64');
  });

  test('release tap step fails by secret name without attempting publication', () => {
    const missing = run('sh', ['scripts/publish-homebrew-tap.sh', join(scratch, 'no-formula.rb'), '1.2.3'], { HOMEBREW_TAP_TOKEN: '' });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('HOMEBREW_TAP_TOKEN');
    const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(workflow).toContain('name: require the Homebrew tap token');
    expect(workflow).toContain('sh scripts/publish-homebrew-tap.sh');
    expect(workflow).not.toContain('npm publish');
    expect(readFileSync('Formula/madarch.rb', 'utf8')).toContain('brew install shady2k/tap/madarch');
    expect(readFileSync('Formula/madarch.rb', 'utf8')).toContain('(libexec / \"madarch-bin\").chmod 0755');
    expect(readFileSync('README.md', 'utf8')).toContain('brew install shady2k/tap/madarch');
    expect(readFileSync('scripts/install.sh', 'utf8')).toContain('brew install shady2k/tap/madarch');
  });

  test('the release smokes read the wiki through the one app\'s routes', () => {
    for (const file of ['.github/workflows/release.yml', '.github/workflows/clean-installs.yml', 'scripts/smoke-binary.sh', 'scripts/clean-homebrew-walk.sh']) {
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain('/api/product');
    }
    expect(readFileSync('.github/workflows/release.yml', 'utf8')).toContain('scripts/smoke-binary.sh');
    expect(readFileSync('scripts/smoke-binary.sh', 'utf8')).toContain('api/status');
  });

  test('the release smokes sign in before reading the wiki', () => {
    const smoke = readFileSync('scripts/smoke-binary.sh', 'utf8');
    expect(smoke).toContain('login --home');
    expect(smoke).toContain('session.headers');
    const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(workflow).toContain("'login', '--home'");
    expect(workflow).toContain('-WebSession');
  });

  test('the build smoke gives its diagram read a bounded budget and keeps the render checks', () => {
    const build = readFileSync('scripts/build-binary.ts', 'utf8');
    expect(build).toContain("MADARCH_READ_DEADLINE_MS: '120000'");
    // The budget reaches the daemon `init` starts through its inherited environment; ordinary servers keep the 30 s default.
    const daemon = readFileSync('src/product/daemon.ts', 'utf8');
    expect(daemon).toContain('startupChildEnv({ ...process.env, MADARCH_DAEMON_TOKEN: token, MADARCH_APP_DIST: resolve(appDist) })');
    expect(readFileSync('src/knowledge/product.ts', 'utf8')).toContain('Number(this.env.MADARCH_READ_DEADLINE_MS ?? 30_000)');
    // The diagram check still demands the renderer's page: HTTP 200, the HTML document and rendered node ids.
    expect(build).toContain('render/diagram?entity=${encodeURIComponent(entity)}&format=archify&lang=ru');
    expect(build).toContain("!diagram.ok || !drawn.toLowerCase().includes('<!doctype html') || !drawn.includes('data-node-id')");
  });

  test('the Windows release smoke keeps its products home on the user temp folder', () => {
    const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
    const step = workflow.slice(workflow.indexOf('name: prove the Windows binary'), workflow.indexOf('- name: checksum'));
    expect(step).toContain('[System.IO.Path]::GetTempPath()');
    expect(step).not.toContain('$env:RUNNER_TEMP');
    expect(step).toContain("'init', '--template', 'everything', '--home', $products");
    expect(step).toContain("$status.manifest -eq 'not-filled'");
    expect(step).toContain('<div id="root"');
  });
});
