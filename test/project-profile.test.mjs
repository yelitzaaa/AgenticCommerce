import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPlan } from '../src/planner.mjs';
import { expandScope, latestRun, loadProject, projectRoot, resolveRun, saveLatestRun, saveProject } from '../src/project-profile.mjs';
import { snapshotRepository, stateDirectory } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(path.join(root, 'module'));
  writeFileSync(path.join(root, 'module', 'source.php'), '<?php return 1;\n');
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve existing work.\n');
  return root;
}

const config = { version: 1, workflow: 'planning', request: 'Inspect the selected synthetic source.',
  scope: { paths: ['module/source.php'], environment: 'local' },
  authorization: { applicationChanges: false, testExecution: false },
  security: { assessment: 'unknown', areas: [], reason: 'Discovery has not assessed the source.' },
  budget: { maxTaskDispatches: 12, maxReworkRounds: 0 } };

test('project roots and scope expansion select only explicit included source and applicable guidance', (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, 'outside.php'), '<?php return 2;\n');
  writeFileSync(path.join(root, 'module', 'AGENTS.md'), 'Module constraints.\n');
  assert.equal(projectRoot(path.join(root, 'module')), root);
  const selected = expandScope(root, ['module']);
  assert.deepEqual(selected.paths, ['module/AGENTS.md', 'module/source.php']);
  assert.deepEqual(selected.excluded, []);
  assert.deepEqual(selected.context.files.map(({ path: name }) => name), ['AGENTS.md', 'module/AGENTS.md', 'module/source.php']);
  assert.equal(existsSync(stateDirectory(root)), false);
  for (const invalid of [[], ['.'], ['module/../outside.php'], ['/tmp/source.php'], ['./module'], ['module//source.php'], ['module/*.php'], ['module\\source.php']]) {
    assert.throws(() => expandScope(root, invalid), /Choose/);
  }
});

test('folder omissions are visible while explicit unsafe files fail before context dispatch', (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, '.gitignore'), 'module/ignored/\n');
  mkdirSync(path.join(root, 'module', 'ignored'));
  writeFileSync(path.join(root, 'module', 'ignored', 'private.php'), 'Do not include.');
  writeFileSync(path.join(root, 'module', '.env'), 'Do not include credentials.');
  writeFileSync(path.join(root, 'module', 'binary.dat'), Buffer.from([0, 1]));
  writeFileSync(path.join(root, 'module', 'invalid.txt'), Buffer.from([255]));
  symlinkSync('source.php', path.join(root, 'module', 'linked.php'));
  const selected = expandScope(root, ['module']);
  assert.deepEqual(selected.paths, ['module/source.php']);
  assert.deepEqual(selected.excluded.map(({ path: name }) => name).sort(), ['module/.env', 'module/binary.dat', 'module/ignored/', 'module/invalid.txt', 'module/linked.php'].sort());
  for (const invalid of ['module/.env', 'module/binary.dat', 'module/ignored/private.php', 'module/invalid.txt', 'module/linked.php']) {
    assert.throws(() => expandScope(root, [invalid]), /Sensitive|Binary|Git snapshot|UTF-8|Symlinks/);
  }
});

test('scope byte limit includes applicable guidance and validates its own safety', (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, 'module', 'source.php'), 'a'.repeat(64 * 1024));
  assert.throws(() => expandScope(root, ['module/source.php']), /64 KiB/);
  writeFileSync(path.join(root, 'module', 'source.php'), '<?php return 1;');
  unlinkSync(path.join(root, 'AGENTS.md'));
  symlinkSync(path.join(root, 'module', 'source.php'), path.join(root, 'AGENTS.md'));
  assert.throws(() => expandScope(root, ['module/source.php']), /Symlinks/);
});

test('remembered file scopes reject a replacement directory before expanding its contents', (t) => {
  const root = fixture(t);
  const profile = saveProject(root, { platform: 'codex', paths: ['module/source.php'] });
  unlinkSync(path.join(root, 'module', 'source.php'));
  mkdirSync(path.join(root, 'module', 'source.php'));
  writeFileSync(path.join(root, 'module', 'source.php', 'new-private.php'), 'Unapproved source.');
  writeFileSync(path.join(root, 'module', 'source.php', 'AGENTS.md'), 'a'.repeat(64 * 1024 + 1));
  assert.deepEqual(loadProject(root), profile);
  assert.throws(() => expandScope(root, profile.paths, { filesOnly: true }), /no longer a file.*commerce setup/);
  assert.throws(() => saveProject(root, { platform: 'codex', paths: profile.paths }), /no longer a file.*commerce setup/);
});

test('setup persists a private exact profile without source permissions or content and survives source deletion', (t) => {
  const root = fixture(t);
  assert.throws(() => loadProject(root), /commerce setup/);
  const before = readFileSync(path.join(root, 'module', 'source.php'));
  const profile = saveProject(root, { platform: 'claude', paths: ['module/source.php'] });
  assert.deepEqual(profile, { version: 1, root, platform: 'claude', paths: ['module/source.php'] });
  const file = path.join(stateDirectory(root), 'project.json');
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(path.join(root, 'module', 'source.php')), before);
  unlinkSync(path.join(root, 'module', 'source.php'));
  assert.deepEqual(loadProject(root), profile);
  assert.throws(() => expandScope(root, profile.paths), /does not exist/);
  for (const invalid of [
    { platform: 'unknown', paths: ['module/source.php'] },
    { platform: 'codex', paths: ['module'] },
    { platform: 'codex', paths: ['module/source.php'], authorization: { applicationChanges: true } },
  ]) assert.throws(() => saveProject(root, invalid));
  writeFileSync(file, JSON.stringify({ ...profile, root: '/different-root' }));
  assert.throws(() => loadProject(root), /different Git checkout/);
  writeFileSync(file, JSON.stringify({ ...profile, authorization: true }));
  assert.throws(() => loadProject(root), /unsupported fields/);
});

test('setup refuses symlink metadata files and parents without changing their targets', (t) => {
  const root = fixture(t);
  const outside = path.join(root, 'outside.json');
  writeFileSync(outside, 'Untouched.');
  const state = stateDirectory(root);
  mkdirSync(state);
  symlinkSync(outside, path.join(state, 'project.json'));
  assert.throws(() => saveProject(root, { platform: 'codex', paths: ['module/source.php'] }), /Symlink/);
  assert.equal(readFileSync(outside, 'utf8'), 'Untouched.');
  assert.throws(() => loadProject(root), /Symlink/);
  unlinkSync(path.join(state, 'project.json'));
  rmSync(state, { recursive: true });
  symlinkSync(path.join(root, 'module'), state);
  assert.throws(() => saveProject(root, { platform: 'codex', paths: ['module/source.php'] }), /Symlink/);
  assert.equal(existsSync(path.join(root, 'module', 'project.json')), false);
});

test('latest run is an explicit validated pointer to a saved local plan with no arbitrary fallback', (t) => {
  const root = fixture(t);
  assert.equal(latestRun(root), null);
  const plan = createPlan(config, snapshotRepository(root));
  const saved = savePlan(plan);
  assert.equal(latestRun(root), null);
  assert.equal(resolveRun(root, plan.runId), saved);
  assert.throws(() => resolveRun(root, '../outside'), /saved run identifier/);
  assert.equal(saveLatestRun(root, plan.runId), saved);
  assert.equal(latestRun(root), saved);
  const pointer = path.join(stateDirectory(root), 'latest.json');
  assert.equal(lstatSync(pointer).mode & 0o777, 0o600);
  assert.throws(() => saveLatestRun(root, '../outside'), /saved run identifier/);
  writeFileSync(pointer, JSON.stringify({ version: 1, root, runId: '../outside' }));
  assert.throws(() => latestRun(root), /saved run identifier/);
  saveLatestRun(root, plan.runId);
  const record = JSON.parse(readFileSync(path.join(saved, 'run.json'), 'utf8'));
  record.snapshot.root = '/different-checkout';
  writeFileSync(path.join(saved, 'run.json'), JSON.stringify(record));
  assert.throws(() => latestRun(root), /inconsistent/);
});

test('latest run refuses copied foreign plans and symlinked run records', (t) => {
  const root = fixture(t);
  const foreign = fixture(t);
  const wrong = createPlan(config, snapshotRepository(foreign));
  wrong.snapshot.root = foreign;
  mkdirSync(stateDirectory(root), { recursive: true });
  // Save through the normal store, then copy the complete record into the wrong checkout.
  const foreignRun = savePlan(wrong);
  const destination = path.join(stateDirectory(root), wrong.runId);
  mkdirSync(destination);
  for (const name of ['run.json', 'events.jsonl']) writeFileSync(path.join(destination, name), readFileSync(path.join(foreignRun, name)));
  assert.throws(() => saveLatestRun(root, wrong.runId), /does not belong/);
  const plan = createPlan(config, snapshotRepository(root));
  const saved = savePlan(plan);
  saveLatestRun(root, plan.runId);
  unlinkSync(path.join(saved, 'run.json'));
  symlinkSync(path.join(foreignRun, 'run.json'), path.join(saved, 'run.json'));
  assert.throws(() => latestRun(root), /Symlink/);
});
