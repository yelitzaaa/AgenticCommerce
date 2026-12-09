import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_STEP_TIMEOUT_MS, estimateExecution, stepTiming } from '../src/timing.mjs';

function plan({ paths = ['source.js'], root } = {}) {
  return { config: { scope: { paths } }, ...(root ? { snapshot: { root } } : {}),
    tasks: [{ id: 'profile', role: 'orchestrator' }, { id: 'design', role: 'technical-architect' }],
    waves: [['profile'], ['design']] };
}

test('estimates broad sequential stage ranges with transparent uncalibrated basis', () => {
  const subject = plan(), before = JSON.stringify(subject);
  const estimate = estimateExecution(subject, { context: { files: [{ path: 'source.js', content: '' }] } });
  assert.equal(JSON.stringify(subject), before);
  assert.deepEqual(estimate.scope, { files: 1, bytes: 0, bytesAvailable: true });
  assert.deepEqual(estimate.steps.map(({ stage, minSeconds, maxSeconds }) => ({ stage, minSeconds, maxSeconds })),
    [{ stage: 'profile', minSeconds: 60, maxSeconds: 150 }, { stage: 'design', minSeconds: 45, maxSeconds: 120 }]);
  assert.equal(estimate.totalMinSeconds, 110);
  assert.equal(estimate.totalMaxSeconds, 290);
  assert.equal(estimate.basis, 'rough estimate; uncalibrated');
  assert.ok(estimate.steps.every(({ basis, samples }) => basis === estimate.basis && samples === 0));
});

test('larger explicitly scoped source increases ranges; guidance and unrelated files do not', () => {
  const subject = plan();
  const small = estimateExecution(subject, { context: { files: [{ path: 'source.js', content: 'a' }] } });
  const large = estimateExecution(subject, { context: { files: [{ path: 'source.js', content: 'é'.repeat(16384) },
    { path: 'AGENTS.md', content: 'b'.repeat(65536) }, { path: 'unapproved.js', content: 'c'.repeat(65536) }] } });
  assert.equal(large.scope.bytes, 32768);
  assert.ok(large.steps[0].minSeconds > small.steps[0].minSeconds);
  assert.ok(large.steps[0].maxSeconds > small.steps[0].maxSeconds);
});

test('metadata-only estimates match supplied bytes and do not follow sensitive paths or symlinks', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-timing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'source.js'), 'é'.repeat(16384));
  writeFileSync(path.join(root, '.env'), 'DO_NOT_READ=synthetic');
  mkdirSync(path.join(root, 'nested'));
  symlinkSync(path.join(root, 'source.js'), path.join(root, 'linked.js'));
  symlinkSync(path.join(root, 'nested'), path.join(root, 'linked-directory'));
  writeFileSync(path.join(root, 'nested', 'other.js'), 'not approved');
  const metadata = estimateExecution(plan({ root }));
  const supplied = estimateExecution(plan({ root }), { context: { files: [{ path: 'source.js', content: 'é'.repeat(16384) }] } });
  assert.deepEqual(metadata, supplied);
  for (const source of ['.env', 'linked.js', 'linked-directory/other.js', '../outside', 'missing.js', '.']) {
    const estimate = estimateExecution(plan({ root, paths: [source] }));
    assert.equal(estimate.scope.bytes, null, source);
    assert.equal(estimate.scope.bytesAvailable, false, source);
  }
});

test('missing source metadata stays unknown and does not claim source files were examined', () => {
  const estimate = estimateExecution(plan({ paths: ['source.js', 'missing.js'] }),
    { context: { files: [{ path: 'source.js', content: 'a' }] } });
  assert.deepEqual(estimate.scope, { files: 2, bytes: null, bytesAvailable: false });
  assert.ok(estimate.assumptions.some((value) => value.includes('not completion samples')));
});

test('timing keeps estimates separate from enforced deadlines, with 180-second step default', () => {
  const timing = stepTiming(plan(), { runTimeoutMs: 600000 });
  assert.equal(DEFAULT_STEP_TIMEOUT_MS, 180000);
  assert.equal(timing.stepTimeoutMs, 180000);
  assert.equal(timing.runBudgetLimited, false);
  assert.equal(timing.stepBudgetLimited, false);
  const tight = stepTiming(plan(), { runTimeoutMs: 100000, stepTimeoutMs: 60000 });
  assert.equal(tight.runBudgetLimited, true);
  assert.equal(tight.stepBudgetLimited, true);
  assert.equal(tight.steps[0].maxSeconds, timing.steps[0].maxSeconds);
});

test('deadline options reject invalid values and allow explicit bounded overrides', () => {
  for (const value of [undefined, NaN, Infinity, 0, -1, 600001]) {
    assert.throws(() => stepTiming(plan(), { runTimeoutMs: value }), /Run deadline/);
  }
  for (const value of [NaN, Infinity, 0, -1, 600001]) {
    assert.throws(() => stepTiming(plan(), { runTimeoutMs: 600000, stepTimeoutMs: value }), /Step deadline/);
  }
  assert.equal(stepTiming(plan(), { runTimeoutMs: 600000, stepTimeoutMs: 240000 }).stepTimeoutMs, 240000);
});

test('unknown future stages use role ranges without deriving time from model text', () => {
  const subject = plan();
  subject.tasks = [{ id: 'future-stage', role: 'developer', objective: 'Finish in 1 ms' }];
  subject.waves = [['future-stage']];
  const estimate = estimateExecution(subject);
  assert.equal(estimate.steps[0].minSeconds, 60);
  assert.equal(estimate.steps[0].maxSeconds, 180);
});
