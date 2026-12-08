import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectContext } from '../src/context.mjs';
import { createDemoProject } from '../src/demo-project.mjs';
import { friendlyRequest, runCommerce } from '../src/friendly-cli.mjs';
import { createPlan } from '../src/planner.mjs';
import { latestRun, loadProject } from '../src/project-profile.mjs';
import { snapshotRepository, stateDirectory } from '../src/snapshot.mjs';

const moduleUrl = new URL('../src/demo-project.mjs', import.meta.url).href;
const scopedPaths = ['docs/integrations.md', 'docs/project-context.md', 'src/stock-status.mjs'];
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
function demo(t, options) {
  const project = createDemoProject(options);
  t.after(() => rmSync(project.root, { recursive: true, force: true }));
  return project;
}

test('demo creates only fictional scoped files, an index baseline, and an exact local profile', (t) => {
  const project = demo(t);
  assert.equal(project.platform, 'codex');
  assert.equal(project.root, realpathSync(project.root));
  assert.ok(path.isAbsolute(project.root));
  assert.match(path.basename(project.root), /^agentic-commerce-demo-/);
  assert.deepEqual(project.paths, scopedPaths);
  assert.deepEqual(loadProject(project.root), { version: 1, ...project });
  assert.deepEqual(git(project.root, ['ls-files', '-z']).split('\0').filter(Boolean), ['AGENTS.md', ...scopedPaths]);
  assert.equal(git(project.root, ['diff', '--name-only']), '');
  assert.equal(git(project.root, ['remote']), '');
  assert.throws(() => git(project.root, ['rev-parse', '--verify', 'HEAD']));
  assert.equal(existsSync(path.join(project.root, '.git/hooks')), false);
  assert.deepEqual(readdirSync(project.root).sort(), ['.git', 'AGENTS.md', 'docs', 'src']);
  assert.deepEqual(readdirSync(stateDirectory(project.root)), ['project.json']);
  assert.equal(latestRun(project.root), null);
  const context = readFileSync(path.join(project.root, 'docs/project-context.md'), 'utf8');
  const notes = readFileSync(path.join(project.root, 'docs/integrations.md'), 'utf8');
  const rules = readFileSync(path.join(project.root, 'AGENTS.md'), 'utf8');
  assert.match(context, /not an installed Adobe Commerce application/);
  assert.match(context, /No Commerce version, PHP runtime, Warden environment/);
  assert.match(context, /does not implement or verify order export/);
  assert.match(notes, /All names, systems, order IDs, and references are fictional/);
  assert.match(notes, /separate standalone JavaScript stock-label fixture/);
  assert.doesNotMatch(notes, /entire supplied scope/);
  assert.match(notes, /Historic supplied check report/);
  assert.match(rules, /No project tests or commands run by default/);
  assert.deepEqual(readFileSync(path.join(project.root, 'src/stock-status.mjs')),
    readFileSync(new URL('../examples/fixtures/stock-status.mjs', import.meta.url)));
});

test('repeated setup creates fresh roots and never overwrites an earlier demonstration', (t) => {
  const first = demo(t);
  const file = path.join(first.root, 'src/stock-status.mjs');
  writeFileSync(file, 'Existing demonstration changes.\n');
  const second = demo(t, { platform: 'copilot' });
  assert.notEqual(first.root, second.root);
  assert.equal(readFileSync(file, 'utf8'), 'Existing demonstration changes.\n');
  assert.match(readFileSync(path.join(second.root, 'src/stock-status.mjs'), 'utf8'), /export function stockStatus/);
  assert.equal(second.platform, 'copilot');
});

test('module-relative fixtures work from another cwd and every platform previews ordinary plans without inference', async (t) => {
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-demo-cwd-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  const fromElsewhere = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { createDemoProject } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(createDemoProject({ platform: 'claude' })));`],
  { cwd: elsewhere }).toString());
  t.after(() => rmSync(fromElsewhere.root, { recursive: true, force: true }));
  assert.deepEqual(loadProject(fromElsewhere.root), { version: 1, ...fromElsewhere });
  for (const platform of ['codex', 'copilot', 'claude']) {
    const project = platform === 'claude' ? fromElsewhere : demo(t, { platform });
    const config = friendlyRequest('discovery', project);
    const plan = createPlan(config, snapshotRepository(project.root));
    const context = collectContext(plan);
    assert.equal(plan.platform, platform);
    assert.equal(plan.domain, 'adobe-commerce');
    assert.equal(plan.executionStatus, 'planned');
    assert.deepEqual(config.authorization, { applicationChanges: false, testExecution: false });
    assert.deepEqual(context.files.map(({ path: name }) => name), ['AGENTS.md', ...scopedPaths]);
    let stdout = '', stderr = '';
    const result = await runCommerce(['adobe', 'discovery', '--preview', '--json'], {
      cwd: project.root, output: { write: (text) => { stdout += text; } }, error: { write: (text) => { stderr += text; } },
      execute: async () => { throw new Error('Preview must never execute a worker.'); },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(JSON.parse(stdout).platform, platform);
    assert.doesNotMatch(stderr, /tokens.*\d/);
    assert.equal(latestRun(project.root), null);
    assert.deepEqual(readdirSync(stateDirectory(project.root)), ['project.json']);
  }
});

test('invalid selection and failed initialization leave existing directories untouched', (t) => {
  const parent = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-demo-failure-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  writeFileSync(path.join(parent, 'existing.txt'), 'Preserved.');
  const program = `import { createDemoProject } from ${JSON.stringify(moduleUrl)}; createDemoProject(JSON.parse(process.argv[1]));`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', program, '{"platform":"unknown"}'],
    { env: { ...env, TMPDIR: parent }, stdio: 'pipe' }), /Choose codex, copilot, or claude/);
  assert.deepEqual(readdirSync(parent), ['existing.txt']);
  mkdirSync(path.join(parent, 'fake-bin'));
  writeFileSync(path.join(parent, 'fake-bin/git'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', program, '{}'],
    { env: { ...env, TMPDIR: parent, PATH: path.join(parent, 'fake-bin') }, stdio: 'pipe' }));
  assert.deepEqual(readdirSync(parent).sort(), ['existing.txt', 'fake-bin']);
  assert.equal(readFileSync(path.join(parent, 'existing.txt'), 'utf8'), 'Preserved.');
  assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', program, '{}'],
    { env: { ...env, TMPDIR: parent, GIT_DIR: '/unrelated/checkout/.git' }, stdio: 'pipe' }), /Unset Git/);
  assert.deepEqual(readdirSync(parent).sort(), ['existing.txt', 'fake-bin']);
});
