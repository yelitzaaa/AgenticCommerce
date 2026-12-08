import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';
import { formatProgress } from '../src/terminal.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const resultFor = (input) => ({ taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
    content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic artifact.' })),
  findings: [], questions: [], limitations: ['Only supplied context examined; tests were not executed.'] });
const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-terminal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1;\n');
  const plan = createPlan({ version: 1, workflow: 'review', domain: 'adobe-commerce', platform: 'codex', request: 'Review the synthetic source.',
    scope: { paths: ['source.mjs'], environment: 'local' }, authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic fixture.', areas: [] },
    budget: { maxTaskDispatches: 4, maxReworkRounds: 0 } }, snapshotRepository(root));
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
  const turns = events.filter((event) => event.type === 'worker.completed');
  assert.equal(turns.length, 3);
  assert.deepEqual(turns.map((event) => event.turn), [1, 2, 1]);
  assert.deepEqual(turns.map((event) => event.dispatches), [1, 2, 3]);
  assert.equal(turns[1].usage, null);
  assert.deepEqual(turns[0].totals, { reportedTasks: 1, inputTokens: 1200, outputTokens: 80 });
  assert.deepEqual(events.at(-1).totals, state.usage);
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
  }
});
