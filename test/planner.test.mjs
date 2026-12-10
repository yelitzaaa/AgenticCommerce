import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { schedule, validateConfig, validateEvidence } from '../src/contracts.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { workflows } from '../src/workflows.mjs';

const example = JSON.parse(readFileSync(new URL('../examples/feature.json', import.meta.url), 'utf8'));
const config = (workflow = 'feature') => ({
  ...structuredClone(example), workflow,
  authorization: { applicationChanges: ['feature', 'fix'].includes(workflow), testExecution: false },
  budget: { ...example.budget, maxReworkRounds: ['feature', 'fix'].includes(workflow) ? example.budget.maxReworkRounds : 0 },
});
const fakeSnapshot = { root: '/synthetic', baseRevision: null, identity: 'synthetic-candidate', fileCount: 0 };

function fixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', directory]);
  writeFileSync(path.join(directory, 'source.txt'), 'first\n');
  return directory;
}

test('read-only routes exclude application writes and unauthorized test execution', () => {
  for (const workflow of ['planning', 'investigate', 'review', 'audit', 'clarify']) {
    const plan = createPlan(config(workflow), fakeSnapshot);
    assert.equal(plan.tasks.some((task) => task.scope.actions.includes('application.write')), false);
    assert.equal(plan.tasks.some((task) => task.scope.actions.includes('test.execute')), false);
    assert.equal(plan.tasks.some((task) => task.id === 'implement'), false);
    assert.ok(plan.tasks.every((task) => task.executionStatus === 'planned' && task.qualityOutcome === 'not-assessed'));
  }
});

test('security unknown activates review and known risk cannot be waived', () => {
  assert.ok(createPlan(config(), fakeSnapshot).tasks.some((task) => task.role === 'security'));
  const request = config('review');
  request.security = { assessment: 'not-required', areas: ['authorization'], reason: 'Contradictory input' };
  assert.throws(() => createPlan(request, fakeSnapshot), /cannot be marked/);
});

test('snapshot changes for untracked content, index state, and tracked deletion', (t) => {
  const directory = fixture(t);
  const first = snapshotRepository(directory).identity;
  writeFileSync(path.join(directory, 'source.txt'), 'second\n');
  const second = snapshotRepository(directory).identity;
  assert.notEqual(first, second);
  execFileSync('git', ['-C', directory, 'add', 'source.txt']);
  const indexed = snapshotRepository(directory).identity;
  assert.notEqual(second, indexed);
  rmSync(path.join(directory, 'source.txt'));
  assert.notEqual(indexed, snapshotRepository(directory).identity);
});

test('stale plans and inconsistent event records fail inspection', (t) => {
  const directory = fixture(t);
  const plan = createPlan(config('review'), snapshotRepository(directory));
  const saved = savePlan(plan);
  assert.equal(inspectPlan(saved).snapshotCurrent, true);
  assert.throws(() => savePlan(plan));
  writeFileSync(path.join(directory, 'source.txt'), 'changed\n');
  assert.throws(() => inspectPlan(saved), /Repository changed/);
  writeFileSync(path.join(saved, 'events.jsonl'), '{}\n');
  assert.throws(() => inspectPlan(saved), /inconsistent/);
});

test('workflow graphs have valid dependencies and explicit pending outputs', () => {
  for (const workflow of Object.keys(workflows)) {
    const plan = createPlan(config(workflow), fakeSnapshot);
    assert.equal(plan.waves.flat().length, plan.tasks.length);
    assert.ok(plan.artifacts.every((artifact) => artifact.status === 'pending' && artifact.revision === null));
  }
  assert.throws(() => schedule([
    { id: 'a', role: 'qa', outputs: ['report'], dependsOn: ['b'] },
    { id: 'b', role: 'qa', outputs: ['report'], dependsOn: ['a'] },
  ]), /cycle/);
});

test('scope escapes and insufficient budgets are rejected', () => {
  const request = config();
  request.scope.paths = ['../outside'];
  assert.throws(() => validateConfig(request), /cannot escape/);
  request.scope.paths = ['src'];
  request.budget.maxTaskDispatches = 1;
  assert.throws(() => createPlan(request, fakeSnapshot), /exceeds/);
});

test('evidence requires completed checks and matching revisions', () => {
  const expected = { candidate: 'candidate-1', requirementsRevision: 'requirements-1', designRevision: 'design-1' };
  const evidence = { ...expected, executionStatus: 'completed', qualityOutcome: 'passed', records: ['synthetic-check-reference'] };
  assert.equal(validateEvidence(evidence, expected), evidence);
  assert.throws(() => validateEvidence({ ...evidence, candidate: 'candidate-2' }, expected), /stale/);
  assert.throws(() => validateEvidence({ ...evidence, qualityOutcome: 'failed' }, expected), /passed/);
  assert.throws(() => validateEvidence({ ...evidence, records: [] }, expected), /Supporting/);
});

test('new-project planning can proceed without repository evidence', () => {
  assert.equal(createPlan(config('planning')).codebaseStatus, 'new-project-proposal');
  assert.throws(() => createPlan(config()), /requires a repository/);
});
