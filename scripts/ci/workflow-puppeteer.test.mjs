import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parse } from 'yaml';

const workflowsDir = new URL('../../.github/workflows/', import.meta.url);
const INSTALL_COMMAND = /\bbun\s+(?:install|i)\b/;

function workflowFiles() {
  return readdirSync(workflowsDir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort();
}

function installSteps(job) {
  return (job?.steps ?? []).filter((step) => typeof step?.run === 'string' && INSTALL_COMMAND.test(step.run));
}

function skipsDownload(value) {
  return value !== undefined && (String(value) === '1' || String(value) === 'true');
}

function resetsDownload(value) {
  return value !== undefined && !skipsDownload(value);
}

function workflowsWithInstall() {
  return workflowFiles().flatMap((name) => {
    const workflow = parse(readFileSync(new URL(name, workflowsDir), 'utf8'));
    const jobs = Object.entries(workflow?.jobs ?? {}).filter(([, job]) => installSteps(job).length > 0);
    return jobs.length > 0 ? [{ name, workflow, jobs }] : [];
  });
}

describe('workflows install Puppeteer without downloading Chrome', () => {
  const workflows = workflowsWithInstall();

  it('finds workflows that run bun install', () => {
    assert.ok(workflows.length > 0,
      'expected at least one workflow to run bun install; otherwise this check passes vacuously');
  });

  for (const { name, workflow, jobs } of workflows) {
    it(`${name} sets PUPPETEER_SKIP_DOWNLOAD at the workflow level`, () => {
      const value = workflow?.env?.PUPPETEER_SKIP_DOWNLOAD;
      assert.ok(skipsDownload(value),
        `${name} runs bun install; set workflow-level env PUPPETEER_SKIP_DOWNLOAD: "1" so the install does not fetch Chrome from the CDN (got ${JSON.stringify(value)})`);
    });

    it(`${name} does not reset PUPPETEER_SKIP_DOWNLOAD in installing jobs or steps`, () => {
      for (const [jobName, job] of jobs) {
        const jobValue = job?.env?.PUPPETEER_SKIP_DOWNLOAD;
        assert.ok(!resetsDownload(jobValue),
          `${name} job ${jobName} overrides PUPPETEER_SKIP_DOWNLOAD to ${JSON.stringify(jobValue)}`);
        for (const [index, step] of installSteps(job).entries()) {
          const stepValue = step?.env?.PUPPETEER_SKIP_DOWNLOAD;
          assert.ok(!resetsDownload(stepValue),
            `${name} job ${jobName} install step ${index + 1} overrides PUPPETEER_SKIP_DOWNLOAD to ${JSON.stringify(stepValue)}`);
        }
      }
    });
  }
});
