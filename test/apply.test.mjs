import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { applyCandidate } from '../src/apply.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { digest, snapshotRepository, stateDirectory } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';

const cli = fileURLToPath(new URL('../bin/agentic-commerce.mjs', import.meta.url));
const json = (name) => JSON.parse(readFileSync(name, 'utf8'));
const editJson = (name, edit) => {
  const value = json(name);
  edit(value);
  writeFileSync(name, `${JSON.stringify(value, null, 2)}\n`);
};
const indexOf = (root) => execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z']);
const resultFor = (input) => ({
  taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type, content: 'Synthetic bounded artifact.' })),
  findings: [], questions: [], limitations: ['Only supplied context examined; tests were not executed.'],
});

async function fixture(t, { workflow = 'feature', paths = ['source.js'], security = false, changeResult } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-apply-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const before = Object.fromEntries(paths.map((name) => [name, 'export const value = 1;\n']));
  const after = Object.fromEntries(paths.map((name) => [name, 'export const value = 2;\n']));
  for (const [name, content] of Object.entries({ ...before, 'notes.txt': 'staged notes\n', 'AGENTS.md': 'Preserve unrelated work.\n' })) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  chmodSync(path.join(root, paths[0]), 0o751);
  execFileSync('git', ['-C', root, 'add', '--', ...paths, 'notes.txt', 'AGENTS.md']);
  writeFileSync(path.join(root, 'notes.txt'), 'existing dirty notes\n');
  writeFileSync(path.join(root, 'scratch.txt'), 'existing untracked notes\n');
  const plan = createPlan({
    version: 1, workflow, request: 'Apply a bounded change to the supplied synthetic fixture.',
    scope: { paths, environment: 'local' },
    authorization: { applicationChanges: true, testExecution: false },
    security: { assessment: security ? 'required' : 'not-required',
      reason: security ? 'Exercise independent security review.' : 'Synthetic fixture without trust boundaries.',
      areas: security ? ['untrusted-input'] : [] },
    budget: { maxTaskDispatches: 16, maxReworkRounds: 0 },
  }, snapshotRepository(root));
  const directory = savePlan(plan);
  const execution = await executePlan(plan, directory, {
    preflight: async () => ({ version: 'stub', tools: [], mode: 'context-only' }),
    worker: async (input) => {
      const result = resultFor(input);
      if (input.task.id === 'implement') result.changes = paths.map((name) => ({
        path: name, beforeHash: input.context.files.find((file) => file.path === name).hash, content: after[name],
      }));
      changeResult?.(result, input);
      return { result, events: [] };
    },
  });
  return { root, plan, directory, execution, before, after, paths,
    application: path.join(directory, 'application'), executionRoot: path.join(directory, 'execution') };
}

test('application check validates an unchanged proposal without persisting application state or locks', async (t) => {
  const value = await fixture(t);
  const savedNames = readdirSync(stateDirectory(value.root)).sort();
  const result = applyCandidate(value.directory, { check: true });
  assert.equal(result.applicationStatus, 'ready');
  assert.equal(result.candidateRevision, value.execution.candidate.revision);
  assert.equal(result.qualityOutcome, 'limited');
  assert.deepEqual(result.changedPaths, value.paths);
  assert.equal(existsSync(value.application), false);
  assert.deepEqual(readdirSync(stateDirectory(value.root)).sort(), savedNames);
  assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity);
});

test('feature and fix application preserve modes index and unrelated dirty work and replay only once', async (t) => {
  for (const workflow of ['feature', 'fix']) {
    const value = await fixture(t, { workflow });
    const index = indexOf(value.root);
    const mode = statSync(path.join(value.root, value.paths[0])).mode & 0o777;
    const result = applyCandidate(value.directory);
    assert.equal(result.applicationStatus, 'applied');
    assert.equal(result.qualityOutcome, 'limited');
    assert.equal(readFileSync(path.join(value.root, value.paths[0]), 'utf8'), value.after[value.paths[0]]);
    assert.equal(statSync(path.join(value.root, value.paths[0])).mode & 0o777, mode);
    assert.deepEqual(indexOf(value.root), index);
    assert.equal(readFileSync(path.join(value.root, 'notes.txt'), 'utf8'), 'existing dirty notes\n');
    assert.equal(readFileSync(path.join(value.root, 'scratch.txt'), 'utf8'), 'existing untracked notes\n');
    assert.equal(existsSync(path.join(value.application, 'state.json')), true);
    const after = snapshotRepository(value.root).identity;
    assert.notEqual(after, value.plan.snapshot.identity);
    assert.equal(inspectPlan(value.directory).applicationStatus, 'applied');
    assert.equal(inspectPlan(value.directory).snapshotCurrent, true);
    assert.equal(applyCandidate(value.directory).applicationStatus, 'already-applied');
    assert.equal(snapshotRepository(value.root).identity, after);
    writeFileSync(path.join(value.root, 'scratch.txt'), 'later unrelated edit\n');
    assert.throws(() => applyCandidate(value.directory));
    assert.equal(readFileSync(path.join(value.root, value.paths[0]), 'utf8'), value.after[value.paths[0]]);
    assert.equal(inspectPlan(value.directory).snapshotCurrent, false);
    const changed = snapshotRepository(value.root).identity;
    editJson(path.join(value.application, 'state.json'), (record) => {
      record.afterSnapshot = changed; record.expectedAfterSnapshot = changed;
    });
    assert.throws(() => applyCandidate(value.directory), 'rewriting journal snapshots cannot accept unrelated drift');
    assert.equal(inspectPlan(value.directory).snapshotCurrent, false);
  }
});

test('application refuses source unrelated-file and index drift before any checkout write', async (t) => {
  for (const mutate of [
    ({ root }) => writeFileSync(path.join(root, 'source.js'), 'concurrent source edit\n'),
    ({ root }) => writeFileSync(path.join(root, 'scratch.txt'), 'concurrent unrelated edit\n'),
    ({ root }) => execFileSync('git', ['-C', root, 'add', '--', 'notes.txt']),
  ]) {
    const value = await fixture(t);
    mutate(value);
    const snapshot = snapshotRepository(value.root).identity;
    assert.throws(() => applyCandidate(value.directory));
    assert.equal(snapshotRepository(value.root).identity, snapshot);
    assert.equal(existsSync(value.application), false);
  }
});

test('application revalidates complete saved inputs results candidate patch and activated security', async (t) => {
  const changes = [
    (value) => editJson(path.join(value.executionRoot, 'context.json'), (context) => { context.files[0].content += 'tampered\n'; }),
    (value) => editJson(path.join(value.executionRoot, 'review.input.json'), (input) => { input.candidate.revision = 'stale'; }),
    (value) => editJson(path.join(value.executionRoot, 'review.result.json'), (result) => { result.inputRevision = 'stale'; }),
    (value) => editJson(path.join(value.executionRoot, 'state.json'), (state) => { state.tasks.pop(); }),
    (value) => editJson(path.join(value.executionRoot, 'state.json'), (state) => { state.tasks[0].outcome = 'findings'; }),
    (value) => editJson(path.join(value.executionRoot, 'state.json'), (state) => { state.qualityOutcome = 'findings'; }),
    (value) => editJson(path.join(value.executionRoot, 'state.json'), (state) => { state.artifacts[0].revision = 'altered'; }),
    (value) => editJson(path.join(value.executionRoot, 'candidate.json'), (candidate) => { candidate.changes[0].before = 'altered preimage\n'; }),
    (value) => writeFileSync(path.join(value.executionRoot, 'candidate.patch'), 'altered patch\n'),
    (value) => writeFileSync(path.join(value.executionRoot, 'security.result.json'), '{}\n'),
    (value) => {
      const name = path.join(value.executionRoot, 'review.result.json');
      editJson(name, (result) => { result.artifacts[0].content = 'Altered review artifact.'; });
      editJson(path.join(value.executionRoot, 'state.json'), (state) => {
        state.tasks.find((task) => task.id === 'review').resultRevision = digest(JSON.stringify(json(name)));
      });
    },
  ];
  for (const mutate of changes) {
    const value = await fixture(t, { security: true });
    mutate(value);
    assert.throws(() => applyCandidate(value.directory, { check: true }));
    assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity);
    assert.equal(existsSync(value.application), false);
  }
});

test('candidate review QA and activated security findings or blockers prevent application', async (t) => {
  for (const stage of ['review', 'validate', 'security']) {
    const value = await fixture(t, { security: true, changeResult: (result, input) => {
      if (input.task.id !== stage) return;
      const source = input.context.files.find((file) => file.path === 'source.js');
      result.outcome = 'findings';
      result.findings = [{ severity: 'high', message: 'Synthetic unresolved candidate finding.',
        evidence: [{ path: source.path, line: 1, hash: source.hash }] }];
    } });
    assert.equal(value.execution.executionStatus, 'completed');
    assert.equal(value.execution.qualityOutcome, 'findings');
    assert.throws(() => applyCandidate(value.directory));
    assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity);
  }
  const blocked = await fixture(t, { changeResult: (result, input) => {
    if (input.task.id === 'review') result.outcome = 'blocked';
  } });
  assert.equal(blocked.execution.executionStatus, 'blocked');
  assert.throws(() => applyCandidate(blocked.directory));
  const clear = await fixture(t, { security: true });
  assert.equal(applyCandidate(clear.directory, { check: true }).applicationStatus, 'ready');
  const originalFinding = await fixture(t, { changeResult: (result, input) => {
    if (input.task.id !== 'profile') return;
    const source = input.context.files.find((file) => file.path === 'source.js');
    result.outcome = 'findings';
    result.findings = [{ severity: 'low', message: 'An observation on the original source remains recorded.',
      evidence: [{ path: source.path, line: 1, hash: source.hash }] }];
  } });
  assert.equal(originalFinding.execution.qualityOutcome, 'findings');
  assert.equal(applyCandidate(originalFinding.directory).qualityOutcome, 'findings');
});

test('application refuses hardlinked targets special modes and symlinked parent directories', async (t) => {
  const linked = await fixture(t);
  const external = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-apply-link-'));
  t.after(() => rmSync(external, { recursive: true, force: true }));
  linkSync(path.join(linked.root, 'source.js'), path.join(external, 'linked.js'));
  assert.equal(snapshotRepository(linked.root).identity, linked.plan.snapshot.identity);
  assert.throws(() => applyCandidate(linked.directory));
  assert.equal(readFileSync(path.join(external, 'linked.js'), 'utf8'), linked.before['source.js']);

  const special = await fixture(t);
  chmodSync(path.join(special.root, 'source.js'), 0o4751);
  assert.equal(snapshotRepository(special.root).identity, special.plan.snapshot.identity);
  assert.throws(() => applyCandidate(special.directory));
  assert.equal(readFileSync(path.join(special.root, 'source.js'), 'utf8'), special.before['source.js']);

  const parent = await fixture(t, { paths: ['lib/source.js'] });
  renameSync(path.join(parent.root, 'lib'), path.join(external, 'lib'));
  symlinkSync(path.join(external, 'lib'), path.join(parent.root, 'lib'));
  assert.throws(() => applyCandidate(parent.directory));
  assert.equal(readFileSync(path.join(external, 'lib/source.js'), 'utf8'), parent.before['lib/source.js']);
});

test('application refuses dependency schema migration and Commerce configuration replacements', async (t) => {
  for (const name of ['package.json', 'composer.lock', 'prisma/schema.prisma', 'migrations/001.sql',
    'app/code/Vendor/Module/etc/db_schema.xml', 'app/etc/config.php', '.magento.app.yaml', '.magento/services.yaml',
    '.magento/routes.yaml', '.platform.app.yaml', '.platform/services.yaml', '.platform/routes.yaml']) {
    const value = await fixture(t, { paths: [name] });
    assert.throws(() => applyCandidate(value.directory, { check: true }), name);
    assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity, name);
    assert.equal(existsSync(value.application), false, name);
  }
});

test('caught application failure restores only owned writes and refuses an implicit retry', async (t) => {
  const value = await fixture(t, { paths: ['source.js', 'second.js'] });
  const index = indexOf(value.root);
  let applied = 0;
  assert.throws(() => applyCandidate(value.directory, { onProgress: (event) => {
    if (event.stage !== 'file.applied') return;
    applied++;
    assert.equal(existsSync(path.join(value.application, 'state.json')), true);
    throw new Error('Synthetic interruption after a persisted write.');
  } }));
  assert.equal(applied, 1);
  for (const name of value.paths) assert.equal(readFileSync(path.join(value.root, name), 'utf8'), value.before[name]);
  assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity);
  assert.deepEqual(indexOf(value.root), index);
  assert.throws(() => applyCandidate(value.directory));
});

test('concurrent edits to an applied file survive rollback and require recovery', async (t) => {
  const value = await fixture(t, { paths: ['source.js', 'second.js'] });
  let edited;
  assert.throws(() => applyCandidate(value.directory, { onProgress: (event) => {
    if (event.stage !== 'file.applied') return;
    edited = event.path;
    writeFileSync(path.join(value.root, edited), 'external concurrent edit\n');
    throw new Error('Synthetic failure after an external edit.');
  } }));
  assert.ok(edited);
  assert.equal(readFileSync(path.join(value.root, edited), 'utf8'), 'external concurrent edit\n');
  for (const name of value.paths.filter((name) => name !== edited)) {
    assert.equal(readFileSync(path.join(value.root, name), 'utf8'), value.before[name]);
  }
  assert.equal(json(path.join(value.application, 'state.json')).applicationStatus, 'recovery-required');
  assert.equal(inspectPlan(value.directory).applicationStatus, 'recovery-required');
  assert.equal(inspectPlan(value.directory).snapshotCurrent, false);
  assert.throws(() => applyCandidate(value.directory));
  assert.equal(readFileSync(path.join(value.root, edited), 'utf8'), 'external concurrent edit\n');
});

test('hard process interruption leaves its journal and lock and cannot silently replay', async (t) => {
  const value = await fixture(t, { paths: ['source.js', 'second.js'] });
  const moduleUrl = new URL('../src/apply.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {applyCandidate} from ${JSON.stringify(moduleUrl)}; applyCandidate(${JSON.stringify(value.directory)}, {onProgress: () => process.exit(23)});`], { encoding: 'utf8' });
  assert.equal(child.status, 23, child.stderr);
  const file = path.join(value.application, 'state.json');
  const before = readFileSync(file, 'utf8');
  assert.equal(json(file).applicationStatus, 'applying');
  assert.equal(existsSync(path.join(stateDirectory(value.root), 'application.lock')), true);
  assert.equal(inspectPlan(value.directory).applicationStatus, 'applying');
  assert.equal(inspectPlan(value.directory).snapshotCurrent, false);
  assert.throws(() => applyCandidate(value.directory), /repository lock/);
  assert.throws(() => applyCandidate(value.directory, { check: true }), /manual reconciliation/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('CLI exposes explicit apply and check commands and rejects unrelated selectors', async (t) => {
  const value = await fixture(t);
  const call = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.match(call('--help').stdout, /apply/);
  const checked = call('apply', value.directory, '--check');
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).applicationStatus, 'ready');
  assert.equal(existsSync(value.application), false);
  for (const options of [['--platform', 'codex'], ['--domain', 'generic'], ['--repo', value.root],
    ['--save'], ['--model', 'synthetic'], ['--timeout-seconds', '30']]) {
    const rejected = call('apply', value.directory, ...options);
    assert.notEqual(rejected.status, 0, options.join(' '));
  }
  assert.notEqual(call('inspect', value.directory, '--check').status, 0);
  assert.equal(snapshotRepository(value.root).identity, value.plan.snapshot.identity);
  const applied = call('apply', value.directory);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).applicationStatus, 'applied');
  const replay = call('apply', value.directory);
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(JSON.parse(replay.stdout).applicationStatus, 'already-applied');
});
