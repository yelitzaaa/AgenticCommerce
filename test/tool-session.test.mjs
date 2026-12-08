import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyCandidate } from '../src/apply.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { digest, snapshotRepository } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';
import { taskInput, validateResponse } from '../src/worker-contract.mjs';
import { collectContext } from '../src/context.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });
const json = (name) => JSON.parse(readFileSync(name, 'utf8'));
const resultFor = (input, propose = true) => ({ taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
    content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic scoped artifact.' })),
  findings: [], questions: [], limitations: ['Only frozen source examined; full project runtime is unverified.'],
  ...(propose && input.task.id === 'implement' ? { changes: [{ path: 'source.mjs',
    beforeHash: input.context.files.find((file) => file.path === 'source.mjs').hash, content: 'export const value = 2;\n' }] } : {}) });
const requestTool = (input, name, args) => ({ kind: 'tool', inputRevision: input.inputRevision,
  call: { name, arguments: args }, result: null });

function fixture(t, { checks = false, failure = false, platform = 'codex', maxTaskDispatches = 14, maxToolCallsPerTask = 3 } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-tools-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1;\n');
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve unrelated work.\n');
  writeFileSync(path.join(root, 'check.mjs'), `import { value } from './source.mjs';\nif (value !== ${failure ? 3 : 2}) process.exit(1);\nconsole.log('candidate checked');\n`);
  const config = { version: 1, domain: 'adobe-commerce', platform, workflow: 'feature', request: 'Update only source.mjs to export value 2.',
    scope: { paths: checks ? ['source.mjs', 'check.mjs'] : ['source.mjs'], writePaths: ['source.mjs'], environment: 'local' },
    authorization: { applicationChanges: true, testExecution: checks },
    security: { assessment: 'not-required', reason: 'Synthetic isolated arithmetic fixture.', areas: [] },
    budget: { maxTaskDispatches, maxReworkRounds: 0, maxToolCallsPerTask },
    ...(checks ? { checks: [{ id: 'candidate-unit', command: [process.execPath, 'check.mjs'], timeoutSeconds: 2 }] } : {}) };
  const plan = createPlan(config, snapshotRepository(root));
  return { root, config, plan, directory: savePlan(plan) };
}

test('all platforms route skill-bearing broker calls and replay every input output usage and candidate', async (t) => {
  for (const platform of ['codex', 'copilot', 'claude']) {
    const f = fixture(t, { platform });
    const seen = [];
    const execution = await executePlan(f.plan, f.directory, { preflight, worker: async (input) => {
      seen.push(structuredClone(input));
      const result = !input.toolHistory.length && input.task.id === 'profile'
        ? requestTool(input, 'source.search', { query: 'value' })
        : !input.toolHistory.length && input.task.id === 'implement'
          ? requestTool(input, 'patch.validate', { changes: resultFor(input).changes })
          : { kind: 'result', inputRevision: input.inputRevision, call: null, result: resultFor(input) };
      return { result, usage: { input_tokens: 5, output_tokens: 2 } };
    } });
    assert.equal(execution.executionStatus, 'completed');
    assert.equal(execution.budget.usedTaskDispatches, 10);
    assert.deepEqual(execution.usage, { reportedTasks: 10, inputTokens: 50, outputTokens: 20 });
    const discovery = seen.find((input) => input.task.id === 'profile');
    assert.equal(discovery.platform, platform);
    assert.deepEqual(discovery.skills.map((skill) => skill.id), ['commerce-project-discovery', 'commerce-integration-discovery']);
    assert.equal(digest(discovery.skills[0].content), discovery.skills[0].revision);
    const implemented = seen.filter((input) => input.task.id === 'implement');
    assert.equal(implemented.length, 2);
    assert.equal(implemented[1].toolHistory[0].output.output.applied, false);
    assert.equal(discovery.toolHistory.length, 0, 'earlier inputs are immutable');
    assert.equal(readFileSync(path.join(f.root, 'source.mjs'), 'utf8'), 'export const value = 1;\n');
    assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
    assert.equal(applyCandidate(f.directory).applicationStatus, 'applied');
    assert.equal(readFileSync(path.join(f.root, 'source.mjs'), 'utf8'), 'export const value = 2;\n');
  }
});

test('configured candidate checks run before QA and cached tool evidence cannot rerun or be skipped', async (t) => {
  const f = fixture(t, { checks: true });
  let checkEvidence;
  const execution = await executePlan(f.plan, f.directory, { preflight, worker: async (input) => {
    if (input.task.id === 'validate') {
      checkEvidence = input.checkEvidence;
      assert.equal(checkEvidence.length, 1);
      assert.equal(checkEvidence[0].output.output.status, 'passed');
      assert.equal(checkEvidence[0].output.output.candidateRevision, input.candidate.revision);
      assert.equal(checkEvidence[0].output.output.contextRevision, input.context.revision);
      assert.match(checkEvidence[0].output.output.stdout, /candidate checked/);
      if (!input.toolHistory.length) return { result: requestTool(input, 'check.run', { id: 'candidate-unit' }) };
      assert.deepEqual(input.toolHistory[0].output, checkEvidence[0].output);
    }
    return { result: resultFor(input) };
  } });
  assert.equal(execution.tasks.find((task) => task.id === 'validate').checkStatus, 'passed');
  assert.equal(execution.executionStatus, 'completed');
  const before = digest(JSON.stringify(checkEvidence));
  assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
  assert.equal(digest(JSON.stringify(json(path.join(f.directory, 'execution', 'validate.checks.json')))), before);
  assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
});

test('the supplied feature-checks example executes its actual assertions against an unapplied candidate', async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-example-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const config = JSON.parse(readFileSync(new URL('../examples/feature-checks.json', import.meta.url)));
  for (const name of config.scope.paths) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), readFileSync(new URL(`../${name}`, import.meta.url)));
  }
  const plan = createPlan(config, snapshotRepository(root)), directory = savePlan(plan);
  const execution = await executePlan(plan, directory, { preflight, worker: async (input) => {
    const result = resultFor(input, false);
    if (input.task.id === 'implement') {
      const source = input.context.files.find((file) => file.path.endsWith('stock-status.mjs'));
      result.changes = [{ path: source.path, beforeHash: source.hash,
        content: "export function stockStatus(status) {\n  return status === 'backorder' ? 'Available on back order' : status === true ? 'In stock' : 'Out of stock';\n}\n" }];
    }
    return { result };
  } });
  assert.equal(execution.executionStatus, 'completed');
  assert.equal(execution.tasks.find((task) => task.id === 'validate').checkStatus, 'passed');
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(applyCandidate(directory, { check: true }).applicationStatus, 'ready');
});

test('a failed configured check blocks application even when QA reports delivered', async (t) => {
  const f = fixture(t, { checks: true, failure: true });
  const execution = await executePlan(f.plan, f.directory, { preflight, worker: async (input) => ({ result: resultFor(input) }) });
  assert.equal(execution.executionStatus, 'blocked');
  assert.equal(execution.qualityOutcome, 'blocked');
  assert.equal(execution.tasks.at(-1).checkStatus, 'failed');
  assert.equal(execution.tasks.at(-1).outcome, 'delivered');
  assert.throws(() => applyCandidate(f.directory), /completed, bounded candidate/);
  assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
});

test('supplied check sources remain read-only for both patch tools and final replacements', async (t) => {
  for (const viaTool of [false, true]) {
    const f = fixture(t, { checks: true });
    await assert.rejects(executePlan(f.plan, f.directory, { preflight, worker: async (input) => {
      const result = resultFor(input);
      if (input.task.id === 'implement') {
        result.changes = [{ path: 'check.mjs', beforeHash: input.context.files.find((file) => file.path === 'check.mjs').hash,
          content: 'console.log("false pass");\n' }];
        if (viaTool) return { result: requestTool(input, 'patch.validate', { changes: result.changes }) };
      }
      return { result };
    } }), /explicitly scoped file/);
    assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
  }
});

test('tool calls obey role scope, per-task limits and the shared dispatch budget', async (t) => {
  const forbidden = fixture(t);
  await assert.rejects(executePlan(forbidden.plan, forbidden.directory, { preflight, worker: async (input) => ({
    result: requestTool(input, 'patch.validate', { changes: [] }),
  }) }), /unavailable tool/);
  for (const options of [{ maxToolCallsPerTask: 0 }, { maxTaskDispatches: 8, maxToolCallsPerTask: 1 }]) {
    const f = fixture(t, options);
    await assert.rejects(executePlan(f.plan, f.directory, { preflight, worker: async (input) => ({ result:
      requestTool(input, 'source.read', { path: 'source.mjs' }) }) }), /tool-call budget|task-dispatch budget|dispatch budget/);
    assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
  }
});

test('saved apply reconstructs pure tool outputs and rejects missing or stale check evidence', async (t) => {
  const f = fixture(t);
  await executePlan(f.plan, f.directory, { preflight, worker: async (input) => ({ result:
    input.task.id === 'profile' && !input.toolHistory.length
      ? requestTool(input, 'source.read', { path: 'source.mjs' }) : resultFor(input) }) });
  const toolFile = path.join(f.directory, 'execution', 'profile.turn-1.tool.json');
  const record = json(toolFile); record.output.output.content = 'fabricated';
  writeFileSync(toolFile, JSON.stringify(record));
  assert.throws(() => applyCandidate(f.directory, { check: true }), /tool record changed/);
  const g = fixture(t, { checks: true });
  await executePlan(g.plan, g.directory, { preflight, worker: async (input) => ({ result: resultFor(input) }) });
  writeFileSync(path.join(g.directory, 'execution', 'validate.checks.json'), '[]');
  assert.throws(() => applyCandidate(g.directory, { check: true }), /check evidence is missing/);
});

test('skill and tool revisions are enforced before dispatch and responses bind the exact turn', (t) => {
  const f = fixture(t);
  const input = taskInput(f.plan, f.plan.tasks[0], collectContext(f.plan), []);
  assert.throws(() => validateResponse({ ...requestTool(input, 'source.read', { path: 'source.mjs' }), inputRevision: 'stale' }, input), /exact tool-turn/);
  f.plan.tasks[0].skills[0].revision = 'stale';
  assert.throws(() => taskInput(f.plan, f.plan.tasks[0], collectContext(f.plan), []), /skills or tool contracts changed/);
});
