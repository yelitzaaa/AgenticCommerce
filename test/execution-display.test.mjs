import assert from 'node:assert/strict';
import test from 'node:test';
import { createExecutionDisplay } from '../src/execution-display.mjs';

const task = { stage: 'profile', role: 'orchestrator', platform: 'codex', index: 1, total: 5,
  startedAt: 1000, deadlineAt: 181000, estimate: { minSeconds: 65, maxSeconds: 170, basis: 'uncalibrated' },
  skills: ['commerce-project-discovery', 'commerce-integration-discovery'], tools: ['source.read', 'source.search'] };

function fixture(options = {}) {
  const writes = [], spinners = [];
  let stops = 0;
  const ui = { progress: (text) => writes.push(text),
    panel: (title, lines, options) => { assert.equal(options.stream, 'error'); writes.push([title, ...lines].join('\n')); },
    startLoading: (label, options) => spinners.push({ label, ...options }), stopLoading: () => stops++ };
  return { ...createExecutionDisplay({ ui, platform: 'codex', compact: true, ...options }),
    text: () => writes.join(''), spinners, stops: () => stops };
}

test('compact step heading separates worker and rough timing without repeating the plan', () => {
  const view = fixture();
  view.onProgress({ ...task, type: 'task.started' });
  view.onProgress({ ...task, type: 'worker.started', turn: 1 });
  view.onProgress({ ...task, type: 'worker.activity', turn: 1, activity: 'response-started' });
  assert.match(view.text(), /^\nSTEP 1\/5 · RUNNING\nProject and integration discovery\nWorker: orchestrator · codex/);
  assert.match(view.text(), /Estimate 1m 5s–2m 50s \(rough\) · Deadline 3m/);
  assert.match(view.text(), /Worker turn 1/);
  assert.doesNotMatch(view.text(), /commerce-project-discovery|source.search|Goal:|Activity:|waiting for result/);
  assert.equal(view.spinners.at(-1).label, 'STEP 1/5 · Discovery · turn 1 · waiting for result');
  assert.equal(view.spinners.at(-1).startedAt, task.startedAt);
  assert.ok(view.stops() > 0);
});

test('static activity remains visible and unknown native activity is ignored', () => {
  const view = fixture({ animate: false });
  view.onProgress({ ...task, type: 'worker.activity', turn: 1, activity: 'response-started' });
  const before = view.text(), count = view.spinners.length;
  view.onProgress({ ...task, type: 'worker.activity', turn: 1, activity: 'untrusted-native-output' });
  assert.match(before, /Turn 1 · waiting for result/);
  assert.equal(view.text(), before);
  assert.equal(view.spinners.length, count);
});

test('actual tools, cached evidence and tokens remain in the compact trail', () => {
  const view = fixture();
  view.onProgress({ ...task, type: 'task.started' });
  view.onProgress({ ...task, type: 'tool.started', name: 'source.read', target: 'docs/order notes.md', mode: 'execute' });
  assert.match(view.text(), /Tool: source.read → "docs\/order notes.md"/);
  assert.equal(view.spinners.at(-1).startedAt, task.startedAt);
  view.onProgress({ ...task, type: 'tool.completed', name: 'source.read', status: 'completed', mode: 'execute' });
  view.onProgress({ ...task, type: 'tool.started', name: 'check.run', target: 'unit', mode: 'cached' });
  view.onProgress({ ...task, type: 'tool.completed', name: 'check.run', mode: 'cached' });
  view.onProgress({ ...task, type: 'worker.completed', turn: 1, usage: { input_tokens: 4000, output_tokens: 200 } });
  view.onProgress({ ...task, type: 'worker.completed', turn: 2, usage: null });
  assert.match(view.text(), /source.read: completed/);
  assert.match(view.text(), /check.run.*cached evidence/);
  assert.match(view.text(), /check.run: completed · command not rerun/);
  assert.match(view.text(), /Tokens · turn 1: 4,000 input \+ 200 output = 4,200 total/);
  assert.match(view.text(), /Tokens · turn 2: unavailable/);
});

test('blocked and failed steps preserve exact outcomes, elapsed time and pending stages', () => {
  const view = fixture();
  view.onProgress({ ...task, type: 'task.completed', outcome: 'blocked', elapsedMs: 65000,
    artifacts: ['project-profile'], checks: 'not-run' });
  assert.match(view.text(), /STEP 1\/5 BLOCKED · 1m 5s/);
  assert.match(view.text(), /Saved: project-profile\n  Checks: not-run/);
  view.onProgress({ ...task, type: 'task.failed', status: 'cancelled', phase: 'worker', elapsedMs: 180000 });
  assert.match(view.text(), /STEP 1\/5 CANCELLED · worker · after 3m/);
  view.onProgress({ ...task, type: 'execution.finished', status: 'cancelled', phase: 'worker',
    totals: { reportedTasks: 1, inputTokens: 4, outputTokens: 2 }, dispatches: 2, remainingStages: ['requirements', 'design'] });
  assert.match(view.text(), /RUN CANCELLED/);
  assert.match(view.text(), /partial; 1\/2 turns reported/);
  assert.match(view.text(), /No later steps were started/);
  assert.match(view.text(), /Not run:\n  Requirements\n  Technical design/);
});

test('verbose presentation retains full event details', () => {
  const view = fixture({ compact: false });
  view.onProgress({ ...task, type: 'task.started' });
  view.onProgress({ ...task, type: 'worker.activity', turn: 1, activity: 'response-started' });
  assert.match(view.text(), /Running: profile \(orchestrator\) \| skills: commerce-project-discovery/);
  assert.match(view.text(), /Available tools: source.read, source.search/);
  assert.match(view.text(), /Activity: profile turn 1 \| Model turn started/);
});

test('discovery prerequisite gaps distinguish continued analysis from a stopped step', () => {
  const event = { ...task, type: 'task.completed', outcome: 'blocked', continued: true,
    artifacts: ['technical-design'], checks: 'not-run', elapsedMs: 41000 };
  const view = fixture();
  view.onProgress(event);
  assert.match(view.text(), /STEP 1\/5 COMPLETED · prerequisite gaps · 41s/);
  assert.match(view.text(), /Discovery continues; prerequisites remain unresolved/);
  const verbose = fixture({ compact: false });
  verbose.onProgress(event);
  assert.match(verbose.text(), /blocked.*took 41s/);
  assert.match(verbose.text(), /Prerequisite gaps recorded; discovery continues/);
});
