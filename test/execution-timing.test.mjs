import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { runCommerce } from '../src/friendly-cli.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';
import { estimateExecution } from '../src/timing.mjs';

const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });
const resultFor = (input) => ({
  taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type, content: 'Synthetic timing artifact.' })),
  findings: [], questions: [], limitations: ['Only the supplied synthetic source was examined.'],
});
const sourceRequest = (input) => ({ kind: 'tool', inputRevision: input.inputRevision,
  call: { name: 'source.read', arguments: { path: 'source.mjs' } }, result: null });

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-timing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1;\n');
  const config = { version: 1, workflow: 'review', request: 'Review this synthetic source.',
    scope: { paths: ['source.mjs'], environment: 'local' },
    authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic fixture without trust-boundary changes.', areas: [] },
    budget: { maxTaskDispatches: 8, maxReworkRounds: 0, maxToolCallsPerTask: 3 } };
  const plan = createPlan(config, snapshotRepository(root));
  return { plan, directory: savePlan(plan) };
}

function fakeClock(t) {
  const original = Date.now;
  const initial = original();
  let current = initial;
  Date.now = () => current;
  t.after(() => { Date.now = original; });
  return { initial, now: () => current, advance: (milliseconds) => { current += milliseconds; } };
}

const milliseconds = (value) => typeof value === 'number' ? value : Date.parse(value);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sink = () => ({ content: '', write(text) { this.content += text; return true; } });

async function commerce(root, args, options = {}) {
  const output = sink(), error = sink();
  const result = await runCommerce(args, { cwd: root, input: { isTTY: false }, output, error, ...options });
  return { ...result, stdout: output.content, stderr: error.content };
}

const setup = (root) => commerce(root, ['setup', '--repo', root, '--file', 'source.mjs', '--yes']);

test('default step timeout gives a worker three minutes and permits a turn beyond the old minute cap', async (t) => {
  const { plan, directory } = fixture(t);
  const clock = fakeClock(t);
  const limits = [], progress = [];
  const state = await executePlan(plan, directory, { preflight, timeoutMs: 600000,
    onProgress: (event) => progress.push(event), worker: async (input, options) => {
      limits.push(options.timeoutMs);
      clock.advance(61000);
      return { result: resultFor(input) };
    } });
  assert.equal(state.executionStatus, 'completed');
  assert.deepEqual(limits, [180000, 180000]);
  const starts = progress.filter((event) => event.type === 'task.started');
  assert.deepEqual(starts.map((event) => milliseconds(event.startedAt)), [clock.initial, clock.initial + 61000]);
  assert.ok(starts.every((event) => milliseconds(event.deadlineAt) - milliseconds(event.startedAt) === 180000));
  assert.ok(starts.every((event) => event.estimate && typeof event.estimate === 'object'));
});

test('an explicit larger step timeout is honored and the remaining run deadline clamps later steps', async (t) => {
  const { plan, directory } = fixture(t);
  const clock = fakeClock(t);
  const limits = [], progress = [];
  await executePlan(plan, directory, { preflight, timeoutMs: 400000, stepTimeoutMs: 300000,
    onProgress: (event) => progress.push(event), worker: async (input, options) => {
      limits.push(options.timeoutMs);
      clock.advance(150000);
      return { result: resultFor(input) };
    } });
  assert.deepEqual(limits, [300000, 250000]);
  const starts = progress.filter((event) => event.type === 'task.started');
  assert.equal(milliseconds(starts[0].deadlineAt), clock.initial + 300000);
  assert.equal(milliseconds(starts[1].deadlineAt), clock.initial + 400000);
});

test('broker continuations share a single step deadline and completion reports actual elapsed time', async (t) => {
  const { plan, directory } = fixture(t);
  const clock = fakeClock(t);
  const limits = [], progress = [];
  const state = await executePlan(plan, directory, { preflight, timeoutMs: 600000, stepTimeoutMs: 120000,
    onProgress: (event) => progress.push(event), worker: async (input, options) => {
      if (input.task.id === plan.waves.flat()[0]) {
        limits.push(options.timeoutMs);
        clock.advance(input.toolHistory.length ? 15000 : 30000);
        return { result: input.toolHistory.length ? resultFor(input) : sourceRequest(input) };
      }
      clock.advance(7000);
      return { result: resultFor(input) };
    } });
  assert.equal(state.executionStatus, 'completed');
  assert.deepEqual(limits, [120000, 90000]);
  const completions = progress.filter((event) => event.type === 'task.completed');
  assert.deepEqual(completions.map((event) => event.elapsedMs), [45000, 7000]);
  assert.ok(progress.some((event) => event.type === 'tool.completed' && event.name === 'source.read'));
});

test('invalid per-step timeouts fail before execution storage or platform checks', async (t) => {
  const { plan, directory } = fixture(t);
  let dispatched = false;
  for (const stepTimeoutMs of [0, -1, NaN, Infinity, 600001, '1000']) {
    await assert.rejects(executePlan(plan, directory, { stepTimeoutMs,
      preflight: async () => { dispatched = true; return preflight(); },
      worker: async (input) => { dispatched = true; return { result: resultFor(input) }; },
    }), /step|task/i);
    assert.equal(existsSync(path.join(directory, 'execution')), false);
  }
  assert.equal(dispatched, false);
});

test('live worker activity is allowlisted and sanitized while late completed-turn callbacks are ignored', async (t) => {
  const { plan, directory } = fixture(t);
  const progress = [], callbacks = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const execution = executePlan(plan, directory, { preflight, onProgress: (event) => progress.push(event),
    worker: async (input, { onActivity }) => {
      assert.equal(typeof onActivity, 'function');
      callbacks.push(onActivity);
      if (callbacks.length === 1) {
        onActivity({ activity: 'session-started', text: 'private raw model text', stage: 'forged' });
        onActivity({ activity: 'session-started' });
        onActivity({ activity: 'response-started', payload: { secret: 'private raw model text' } });
        onActivity({ activity: 'private raw model text' });
        onActivity(null);
        onActivity('private raw model text');
        await gate;
        onActivity({ activity: 'response-received' });
      } else {
        callbacks[0]({ activity: 'session-started' });
      }
      return { result: resultFor(input) };
    } });
  await tick();
  assert.deepEqual(progress.filter((event) => event.type === 'worker.activity').map((event) => event.activity),
    ['session-started', 'response-started']);
  release();
  await execution;
  const observed = progress.filter((event) => event.type === 'worker.activity');
  assert.deepEqual(observed.map((event) => event.activity), ['session-started', 'response-started', 'response-received']);
  assert.ok(observed.every((event) => event.stage === plan.waves.flat()[0] && event.turn === 1));
  assert.equal(JSON.stringify(progress).includes('private raw model text'), false);
  const before = progress.length;
  for (const callback of callbacks) callback({ activity: 'session-started' });
  assert.equal(progress.length, before);
  const saved = readFileSync(path.join(directory, 'execution', 'state.json'), 'utf8');
  assert.equal(saved.includes('private raw model text'), false);
});

test('worker activity is ignored after cancellation even if the worker has not returned yet', async (t) => {
  const { plan, directory } = fixture(t);
  const controller = new AbortController();
  const progress = [];
  let callback;
  await assert.rejects(executePlan(plan, directory, { preflight, signal: controller.signal,
    onProgress: (event) => progress.push(event), worker: async (input, { onActivity }) => {
      callback = onActivity;
      onActivity({ activity: 'session-started' });
      controller.abort();
      onActivity({ activity: 'response-started' });
      await tick();
      onActivity({ activity: 'response-received' });
      return { result: resultFor(input) };
    } }), /cancelled|aborted/i);
  assert.deepEqual(progress.filter((event) => event.type === 'worker.activity').map((event) => event.activity), ['session-started']);
  const before = progress.length;
  callback({ activity: 'response-received' });
  assert.equal(progress.length, before);
});

test('worker activity is ignored after a rejected worker turn', async (t) => {
  const { plan, directory } = fixture(t);
  const progress = [];
  let callback;
  await assert.rejects(executePlan(plan, directory, { preflight, onProgress: (event) => progress.push(event),
    worker: async (_input, { onActivity }) => {
      callback = onActivity;
      onActivity({ activity: 'session-started' });
      throw new Error('Synthetic worker failure.');
    } }), /Synthetic worker failure/);
  assert.deepEqual(progress.filter((event) => event.type === 'worker.activity').map((event) => event.activity), ['session-started']);
  const before = progress.length;
  callback({ activity: 'response-received' });
  assert.equal(progress.length, before);
});

test('friendly deadlines validate before inline setup and forward calculated defaults or explicit limits', async (t) => {
  const { plan, directory } = fixture(t);
  const root = plan.snapshot.root;
  for (const value of ['0', '601']) {
    await assert.rejects(commerce(root, ['adobe', 'discovery', '--step-timeout-seconds', value], {
      prompt: () => assert.fail('Invalid timing must fail before setup questions.'),
      execute: () => assert.fail('Invalid timing must not dispatch.'),
    }), /step deadline/i);
    assert.equal(existsSync(path.join(path.dirname(directory), 'project.json')), false);
  }
  await setup(root);
  const seen = [];
  for (const args of [
    ['adobe', 'review', '--yes'],
    ['adobe', 'discovery', '--yes', '--timeout-seconds', '600', '--step-timeout-seconds', '240'],
  ]) {
    await assert.rejects(commerce(root, args, { execute: async (executionPlan, _directory, options) => {
      seen.push({ plan: executionPlan, timeoutMs: options.timeoutMs, stepTimeoutMs: options.stepTimeoutMs });
      throw new Error('Synthetic execution interception.');
    } }), /Synthetic execution interception/);
  }
  const expectedDefault = Math.min(600000, Math.max(300000,
    (estimateExecution(seen[0].plan).totalMaxSeconds + 30) * 1000));
  assert.equal(seen[0].timeoutMs, expectedDefault);
  assert.ok(seen[0].timeoutMs > 300000 && seen[0].timeoutMs <= 600000);
  assert.equal(seen[0].stepTimeoutMs, 180000);
  assert.equal(seen[1].timeoutMs, 600000);
  assert.equal(seen[1].stepTimeoutMs, 240000);
});

test('JSON preview retains an ordinary plan on stdout and sends rough timing and distinct limits to stderr', async (t) => {
  const { plan } = fixture(t);
  const root = plan.snapshot.root;
  await setup(root);
  for (const verbose of [false, true]) {
    await t.test(verbose ? 'verbose' : 'compact', async () => {
      const preview = await commerce(root, ['adobe', 'discovery', '--preview', '--json',
        '--timeout-seconds', '600', '--step-timeout-seconds', '240', ...(verbose ? ['--verbose'] : [])], {
        prompt: () => assert.fail('Preview must not ask questions.'),
        execute: () => assert.fail('Preview must not dispatch.'),
      });
      assert.deepEqual(JSON.parse(preview.stdout), JSON.parse(JSON.stringify(preview.plan)));
      assert.equal(JSON.parse(preview.stdout).config.workflow, 'planning');
      assert.equal(Object.hasOwn(JSON.parse(preview.stdout), 'estimate'), false);
      assert.equal((preview.stderr.match(/Estimated time:/g) ?? []).length, verbose ? preview.plan.tasks.length : 0);
      assert.match(preview.stderr, verbose ? /rough estimate; uncalibrated/ : /rough; uncalibrated/);
      if (!verbose) assert.match(preview.stderr, /Add --verbose for per-step estimates/);
      assert.equal((preview.stderr.match(/Estimated total:/g) ?? []).length, 1);
      assert.match(preview.stderr, /600s run deadline/);
      assert.match(preview.stderr, /Step deadline: 4m maximum per step/);
      assert.match(preview.stderr, /Estimates are separate from deadlines/);
      assert.equal(preview.savedRun, undefined);
    });
  }
});

test('demo preview menu forwards explicit run and step limits to its generated checkout', async (t) => {
  const { plan } = fixture(t);
  const questions = [];
  const demo = await commerce(plan.snapshot.root, ['demo', '--no-animate', '--timeout-seconds', '600',
    '--step-timeout-seconds', '240'], {
    prompt: (question) => { questions.push(question); return '2'; },
    execute: () => assert.fail('Demo preview must not dispatch.'),
  });
  t.after(() => rmSync(demo.project.root, { recursive: true, force: true }));
  assert.equal(questions.length, 1);
  assert.match(questions[0], /Choose 1, 2, or 3/);
  assert.notEqual(demo.project.root, plan.snapshot.root);
  assert.equal(demo.workflow.plan.snapshot.root, demo.project.root);
  assert.match(demo.stdout, /Estimated total:/);
  assert.match(demo.stdout, /600s run deadline/);
  assert.match(demo.stdout, /Step deadline: 4m maximum per step/);
  assert.match(demo.stdout, /Preview only/);
  assert.equal(demo.workflow.savedRun, undefined);
});
