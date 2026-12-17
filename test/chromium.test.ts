import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BROWSER_LAUNCH_TIMEOUT_MS, browserLaunchOptions, resolveBrowserExecutable } from '../scripts/chromium.js';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fakeBrowser(): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-browser-test-'));
  folders.push(folder);
  const executable = join(folder, 'browser');
  writeFileSync(executable, 'fixture');
  chmodSync(executable, 0o755);
  return executable;
}

describe('resolveBrowserExecutable', () => {
  test('uses CHROME before a downloaded browser or PATH', () => {
    const configured = fakeBrowser();
    const installed = fakeBrowser();
    expect(resolveBrowserExecutable({
      env: { CHROME: configured, PATH: '' },
      installedBrowserPath: installed,
    })).toBe(configured);
  });

  test('uses PUPPETEER_EXECUTABLE_PATH when CHROME is empty', () => {
    const configured = fakeBrowser();
    expect(resolveBrowserExecutable({
      env: { CHROME: '', PUPPETEER_EXECUTABLE_PATH: configured, PATH: '' },
      installedBrowserPath: null,
    })).toBe(configured);
  });

  test('uses Puppeteer’s downloaded browser before PATH', () => {
    const installed = fakeBrowser();
    const folder = mkdtempSync(join(tmpdir(), 'madarch-browser-path-'));
    folders.push(folder);
    const pathBrowser = join(folder, 'chromium');
    writeFileSync(pathBrowser, 'fixture');
    chmodSync(pathBrowser, 0o755);
    expect(resolveBrowserExecutable({
      env: { PATH: folder },
      installedBrowserPath: installed,
    })).toBe(installed);
  });

  test('finds Chromium on PATH when no downloaded browser is present', () => {
    const folder = mkdtempSync(join(tmpdir(), 'madarch-browser-path-'));
    folders.push(folder);
    const executable = join(folder, 'chromium');
    writeFileSync(executable, 'fixture');
    chmodSync(executable, 0o755);
    expect(resolveBrowserExecutable({
      env: { PATH: folder },
      installedBrowserPath: null,
    })).toBe(executable);
  });

  test('reports how to provide a browser when none is available', () => {
    expect(() => resolveBrowserExecutable({ env: { PATH: '' }, installedBrowserPath: null }))
      .toThrow('Set CHROME to its executable path');
  });

  test('rejects a configured path that does not exist', () => {
    expect(() => resolveBrowserExecutable({ env: { CHROME: '/missing/chrome', PATH: '' } }))
      .toThrow('Configured browser does not exist: /missing/chrome');
  });
});

describe('browserLaunchOptions', () => {
  test('bounds launch well past Puppeteer’s 30 s default and keeps runner-safe flags', () => {
    const executable = fakeBrowser();
    const previous = process.env.CHROME;
    process.env.CHROME = executable;
    try {
      const options = browserLaunchOptions({ args: ['--disable-gpu'] });
      expect(options.executablePath).toBe(executable);
      expect(options.headless).toBe(true);
      expect(options.timeout).toBe(BROWSER_LAUNCH_TIMEOUT_MS);
      expect(options.timeout).toBeGreaterThan(30_000);
      expect(options.args).toEqual(['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']);
    } finally {
      if (previous === undefined) delete process.env.CHROME;
      else process.env.CHROME = previous;
    }
  });

  test('lets a caller name its own viewport and timeout while keeping the shared launch contract', () => {
    const executable = fakeBrowser();
    const previous = process.env.CHROME;
    process.env.CHROME = executable;
    try {
      const options = browserLaunchOptions({ timeout: 90_000, defaultViewport: { width: 1440, height: 1100 } });
      expect(options.timeout).toBe(90_000);
      expect(options.defaultViewport).toEqual({ width: 1440, height: 1100 });
      expect(options.headless).toBe(true);
      expect(options.args).toEqual(['--no-sandbox', '--disable-dev-shm-usage']);
    } finally {
      if (previous === undefined) delete process.env.CHROME;
      else process.env.CHROME = previous;
    }
  });

  test('honours a caller executablePath without resolving a system browser', () => {
    const previous = process.env.CHROME;
    process.env.CHROME = '/missing/chrome';
    try {
      const options = browserLaunchOptions({ executablePath: '/custom/chrome' });
      expect(options.executablePath).toBe('/custom/chrome');
    } finally {
      if (previous === undefined) delete process.env.CHROME;
      else process.env.CHROME = previous;
    }
  });

  test('keeps defaults when optional fields are explicitly undefined and deduplicates runner flags', () => {
    const executable = fakeBrowser();
    const previous = process.env.CHROME;
    process.env.CHROME = executable;
    try {
      const options = browserLaunchOptions({
        executablePath: undefined,
        headless: undefined,
        timeout: undefined,
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
      });
      expect(options.executablePath).toBe(executable);
      expect(options.headless).toBe(true);
      expect(options.timeout).toBe(BROWSER_LAUNCH_TIMEOUT_MS);
      expect(options.args).toEqual(['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']);
    } finally {
      if (previous === undefined) delete process.env.CHROME;
      else process.env.CHROME = previous;
    }
  });
});
