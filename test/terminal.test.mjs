import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';
import { formatExecutionPlan, formatProgress, stageLabel } from '../src/terminal.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';
import { stepTiming } from '../src/timing.mjs';

const resultFor = (input) => ({ taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
    content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic artifact.' })),
  findings: [], questions: [], limitations: ['Only supplied context examined; full project runtime is unverified.'],
  ...(input.task.id === 'implement' ? { changes: [{ path: 'source.mjs',
    beforeHash: input.context.files.find((file) => file.path === 'source.mjs').hash, content: 'export const value = 2;\n' }] } : {}) });
const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });

function fixture(t, { checks = false, maxTaskDispatches = checks ? 14 : 4 } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-terminal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1;\n');
  if (checks) writeFileSync(path.join(root, 'check.mjs'), "import { value } from './source.mjs';\nif (value !== 2) process.exit(1);\n");
  const plan = createPlan({ version: 1, workflow: checks ? 'feature' : 'review', domain: 'adobe-commerce', platform: 'codex', request: 'Review the synthetic source.',
    scope: { paths: checks ? ['source.mjs', 'check.mjs'] : ['source.mjs'], environment: 'local', ...(checks ? { writePaths: ['source.mjs'] } : {}) },
    authorization: { applicationChanges: checks, testExecution: checks },
    security: { assessment: 'not-required', reason: 'Synthetic fixture.', areas: [] },
    budget: { maxTaskDispatches, maxReworkRounds: 0 },
    ...(checks ? { checks: [{ id: 'candidate-unit', command: [process.execPath, 'check.mjs'], timeoutSeconds: 2 }] } : {}) }, snapshotRepository(root));
  return { plan, directory: savePlan(plan) };
}

test('terminal distinguishes reported zero tokens from unavailable and partial usage', () => {
  const totals = { reportedTasks: 1, inputTokens: 0, outputTokens: 0 };
  const zero = formatProgress({ type: 'worker.completed', stage: 'review', turn: 1,
    usage: { input_tokens: 0, output_tokens: 0 }, totals, dispatches: 1 });
  assert.match(zero, /0 input \+ 0 output = 0 total/);
  assert.doesNotMatch(zero, /unavailable|partial/);
  const missing = formatProgress({ type: 'worker.completed', stage: 'review', turn: 1,
    usage: null, totals: { ...totals, reportedTasks: 0 }, dispatches: 1 });
  assert.match(missing, /usage unavailable/);
  assert.match(missing, /0\/1 turns reported/);
  assert.doesNotMatch(missing, /0 total/);
  const partial = formatProgress({ type: 'execution.finished', status: 'failed',
    totals: { reportedTasks: 1, inputTokens: 1200, outputTokens: 80 }, dispatches: 2 });
  assert.match(partial, /failed.*1,200 input \+ 80 output = 1,280 total/);
  assert.match(partial, /partial; 1\/2 turns reported/);
});

test('progress reports actual skill bindings and every model turn without double counting input', async (t) => {
  const f = fixture(t), events = [];
  const state = await executePlan(f.plan, f.directory, { preflight, onProgress: (event) => events.push(event),
    worker: async (input) => {
      if (input.task.id === 'profile' && !input.toolHistory.length) return {
        result: { kind: 'tool', inputRevision: input.inputRevision, call: { name: 'source.read', arguments: { path: 'source.mjs' } }, result: null },
        usage: { input_tokens: 1200, output_tokens: 80 },
      };
      return { result: resultFor(input), usage: input.task.id === 'profile' ? null : { input_tokens: 0, output_tokens: 0 } };
    } });
  const starts = events.filter((event) => event.type === 'task.started');
  assert.deepEqual(starts.map((event) => event.skills), [['commerce-project-discovery', 'commerce-integration-discovery'], []]);
  assert.deepEqual(starts.map((event) => [event.index, event.total]), [[1, 2], [2, 2]]);
  assert.deepEqual(starts.map((event) => event.tools), [['source.read', 'source.search'], ['source.read', 'source.search']]);
  assert.deepEqual(events.map((event) => event.type), [
    'preflight.started', 'preflight.completed', 'task.started', 'worker.started', 'worker.completed',
    'tool.started', 'tool.completed', 'worker.started', 'worker.completed', 'task.completed', 'integrations.discovered',
    'task.started', 'worker.started', 'worker.completed', 'task.completed', 'execution.finished',
  ]);
  const called = events.filter((event) => event.type === 'tool.started' || event.type === 'tool.completed');
  assert.deepEqual(called.map(({ type, name, mode, status }) => ({ type, name, mode, status })), [
    { type: 'tool.started', name: 'source.read', mode: 'execute', status: undefined },
    { type: 'tool.completed', name: 'source.read', mode: 'execute', status: 'completed' },
  ]);
  assert.equal(events.filter((event) => event.type === 'task.completed').length, 2);
  const turns = events.filter((event) => event.type === 'worker.completed');
  assert.equal(turns.length, 3);
  assert.deepEqual(turns.map((event) => event.turn), [1, 2, 1]);
  assert.deepEqual(turns.map((event) => event.dispatches), [1, 2, 3]);
  assert.equal(turns[1].usage, null);
  assert.deepEqual(turns[0].totals, { reportedTasks: 1, inputTokens: 1200, outputTokens: 80 });
  assert.deepEqual(events.at(-1).totals, state.usage);
  assert.deepEqual(events.at(-1).remainingStages, []);
  assert.deepEqual(state.usage, { reportedTasks: 2, inputTokens: 1200, outputTokens: 80 });
  assert.match(formatProgress(events.at(-1)), /completed.*1,280 total \(partial; 2\/3 turns reported\)/);
});

test('failed and cancelled runs emit final known usage with incomplete coverage', async (t) => {
  for (const cancel of [false, true]) {
    const f = fixture(t), events = [], controller = new AbortController();
    await assert.rejects(executePlan(f.plan, f.directory, { preflight, signal: controller.signal,
      onProgress: (event) => events.push(event), worker: async (input) => {
        if (input.task.id === 'review') {
          if (cancel) controller.abort();
          throw new Error('Synthetic interrupted worker.');
        }
        return { result: resultFor(input), usage: { input_tokens: 50, output_tokens: 5 } };
      } }), /Synthetic interrupted/);
    const summary = events.at(-1);
    assert.equal(summary.type, 'execution.finished');
    assert.equal(summary.status, cancel ? 'cancelled' : 'failed');
    assert.deepEqual(summary.totals, { reportedTasks: 1, inputTokens: 50, outputTokens: 5 });
    assert.match(formatProgress(summary), /55 total \(partial; 1\/2 turns reported\)/);
    assert.equal(events.filter((event) => event.type === 'task.completed').length, 1);
    assert.equal(events.at(-2).type, 'task.failed');
    assert.equal(events.at(-2).phase, 'worker');
    assert.match(formatProgress(summary), /Stopped during worker: review \(code-reviewer\)/);
  }
});

test('the plan names every scheduled worker, skill and available tool without claiming execution', (t) => {
  const f = fixture(t), text = formatExecutionPlan(f.plan);
  assert.equal(stageLabel('profile'), 'Project and integration discovery');
  assert.equal(stageLabel('future-stage'), 'future-stage');
  assert.match(text, /1\/2 Project and integration discovery\n  Worker: orchestrator/);
  assert.match(text, /2\/2 Code review\n  Worker: code-reviewer/);
  assert.match(text, /Skills:\n    commerce-project-discovery\n    commerce-integration-discovery/);
  assert.match(text, /Available tools:\n    source.read\n    source.search/);
  assert.match(text, /not evidence of a tool call/);
  assert.match(text, /per-skill usage is unavailable/);
  assert.doesNotMatch(text, /completed|Tokens:/);
});

test('timing and activity output separates estimates, deadlines, model status and actual duration', (t) => {
  const f = fixture(t), timing = stepTiming(f.plan, { runTimeoutMs: 600000, stepTimeoutMs: 180000 });
  const plan = formatExecutionPlan(f.plan, timing);
  assert.match(plan, /Estimated time:.*rough estimate; uncalibrated/);
  assert.match(plan, /Estimated total:/);
  const start = formatProgress({ type: 'task.started', stage: 'profile', role: 'orchestrator', index: 1, total: 2,
    skills: [], tools: [], estimate: timing.steps[0], startedAt: 100000, deadlineAt: 280000 });
  assert.match(start, /Estimated step time:/);
  assert.match(start, /Effective step deadline: 3m/);
  assert.match(start, /Goal: Inspect supplied project/);
  assert.match(formatProgress({ type: 'worker.activity', stage: 'profile', turn: 1, activity: 'session-started' }), /Model session started/);
  assert.equal(formatProgress({ type: 'worker.activity', activity: 'unrecognized-private-text' }), null);
  assert.match(formatProgress({ type: 'task.completed', stage: 'profile', index: 1, total: 2,
    outcome: 'delivered', artifacts: [], checks: 'not-run', elapsedMs: 91000 }), /took 1m 31s/);
  assert.match(formatProgress({ type: 'task.failed', stage: 'profile', index: 1, total: 2,
    phase: 'worker', status: 'failed', elapsedMs: 181000 }), /after 3m 1s/);
  assert.match(formatProgress({ type: 'tool.started', name: 'source.read', stage: 'profile', role: 'orchestrator',
    turn: 1, mode: 'execute', target: 'source.mjs' }), /target: "source.mjs"/);
});

test('tool failures stop the current step without a completed tool or later step', async (t) => {
  const f = fixture(t), events = [];
  await assert.rejects(executePlan(f.plan, f.directory, { preflight, onProgress: (event) => events.push(event),
    worker: async (input) => ({ result: { kind: 'tool', inputRevision: input.inputRevision,
      call: { name: 'source.read', arguments: { path: 'outside.mjs' } }, result: null } }) }), /outside supplied context/);
  assert.equal(events.filter((event) => event.type === 'tool.started').length, 1);
  assert.equal(events.filter((event) => event.type === 'tool.completed').length, 0);
  assert.equal(events.filter((event) => event.type === 'task.completed').length, 0);
  assert.equal(events.at(-2).phase, 'tool');
  assert.equal(events.at(-1).stage, 'profile');
  assert.equal(events.at(-1).status, 'failed');
  assert.deepEqual(events.at(-1).remainingStages, ['review']);
});

test('a failed capability probe starts no worker and forwards no raw error detail', async (t) => {
  const f = fixture(t), events = [];
  await assert.rejects(executePlan(f.plan, f.directory, { onProgress: (event) => events.push(event),
    preflight: async () => { throw new Error('synthetic-private-error'); },
    worker: async () => { assert.fail('No worker may start after a failed capability probe.'); } }), /synthetic-private-error/);
  assert.deepEqual(events.map((event) => event.type), ['preflight.started', 'execution.finished']);
  assert.equal(events.at(-1).phase, 'preflight');
  assert.equal(events.at(-1).stage, undefined);
  assert.deepEqual(events.at(-1).remainingStages, ['profile', 'review']);
  assert.match(formatProgress(events.at(-1)), /Not run:\n  Project and integration discovery\n  Code review/);
  assert.doesNotMatch(JSON.stringify(events), /synthetic-private-error/);
});

test('automatic configured checks execute once and cached calls are identified separately', async (t) => {
  const f = fixture(t, { checks: true }), events = [];
  await executePlan(f.plan, f.directory, { preflight,
    onProgress: (event) => {
      events.push(event);
      if (event.type === 'task.completed') {
        const state = JSON.parse(readFileSync(path.join(f.directory, 'execution', 'state.json'), 'utf8'));
        assert.equal(state.tasks.find((task) => task.id === event.stage).executionStatus, 'completed');
        assert.equal(state.events.at(-1).type, 'task.completed');
      }
    },
    worker: async (input) => {
      if (input.task.id === 'validate' && !input.toolHistory.length) return { result: {
        kind: 'tool', inputRevision: input.inputRevision, call: { name: 'check.run', arguments: { id: 'candidate-unit' } }, result: null,
      } };
      return { result: resultFor(input), events: [{ secret: 'synthetic-native-event-must-not-be-forwarded' }] };
    } });
  const tools = events.filter((event) => ['tool.started', 'tool.completed'].includes(event.type));
  assert.deepEqual(tools.map(({ type, name, mode, status, turn }) => ({ type, name, mode, status, turn })), [
    { type: 'tool.started', name: 'check.run', mode: 'execute', status: undefined, turn: undefined },
    { type: 'tool.completed', name: 'check.run', mode: 'execute', status: 'passed', turn: undefined },
    { type: 'tool.started', name: 'check.run', mode: 'cached', status: undefined, turn: 1 },
    { type: 'tool.completed', name: 'check.run', mode: 'cached', status: 'passed', turn: 1 },
  ]);
  assert.ok(events.findIndex((event) => event.type === 'tool.completed' && event.mode === 'execute')
    < events.findIndex((event) => event.type === 'worker.started' && event.stage === 'validate'));
  assert.equal(events.find((event) => event.type === 'task.completed' && event.stage === 'validate').checks, 'passed');
  assert.match(formatProgress(tools.at(-1)), /cached evidence; command was not rerun/);
  assert.doesNotMatch(JSON.stringify(events), /synthetic-native-event-must-not-be-forwarded|arguments|inputRevision/);
  assert.doesNotMatch(JSON.stringify(tools), /check.mjs/);
});

test('a budget failure before dispatch names the pending step instead of the completed worker', async (t) => {
  const f = fixture(t, { maxTaskDispatches: 2 }), events = [];
  await assert.rejects(executePlan(f.plan, f.directory, { preflight, onProgress: (event) => events.push(event),
    worker: async (input) => ({ result: !input.toolHistory.length ? {
      kind: 'tool', inputRevision: input.inputRevision, call: { name: 'source.read', arguments: { path: 'source.mjs' } }, result: null,
    } : resultFor(input) }) }), /task-dispatch budget/);
  assert.equal(events.at(-1).stage, 'review');
  assert.equal(events.at(-1).role, 'code-reviewer');
  assert.deepEqual(events.at(-1).remainingStages, ['review']);
  assert.deepEqual(events.filter((event) => event.type === 'task.completed').map((event) => event.stage), ['profile']);
});

test('a blocked worker explicitly lists downstream stages that did not run', async (t) => {
  const f = fixture(t), events = [];
  const state = await executePlan(f.plan, f.directory, { preflight, onProgress: (event) => events.push(event),
    worker: async (input) => ({ result: { ...resultFor(input), outcome: 'blocked' } }) });
  assert.equal(state.executionStatus, 'blocked');
  assert.equal(events.at(-1).status, 'blocked');
  assert.deepEqual(events.at(-1).remainingStages, ['review']);
  assert.match(formatProgress(events.at(-1)), /Not run:\n  Code review/);
});
