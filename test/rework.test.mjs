import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyCandidate } from '../src/apply.mjs';
import { executePlan } from '../src/executor.mjs';
import { friendlyRequest, runCommerce } from '../src/friendly-cli.mjs';
import { renderReport, renderSummary } from '../src/friendly-report.mjs';
import { createPlan } from '../src/planner.mjs';
import { saveLatestRun, saveProject } from '../src/project-profile.mjs';
import { attemptPrefix } from '../src/rework.mjs';
import { digest, snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const edit = (file, mutate) => { const value = json(file); mutate(value); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };
const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });
const sink = () => ({ content: '', write(value) { this.content += value; } });

function fixture(t, { rounds = 1, workflow = 'feature', checks = false, coverage = false, unmapped = false,
  security = false, domain = 'generic', dispatches = 40, toolCalls = 3 } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-rework-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1;\n');
  writeFileSync(path.join(root, 'other.mjs'), 'export const extra = 1;\n');
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve unrelated work.\n');
  const log = path.join(root, '.git', 'check-executions.txt');
  writeFileSync(path.join(root, 'check.mjs'), `import { appendFileSync } from 'node:fs';\nimport { value } from './source.mjs';\nappendFileSync(${JSON.stringify(log)}, value + '\\n');\nif (value !== 3) process.exit(1);\n`);
  const config = { version: 1, workflow, domain, request: 'Set the synthetic value to 3 and preserve the secondary change.',
    scope: { paths: ['source.mjs', 'other.mjs', ...(checks ? ['check.mjs'] : [])],
      writePaths: ['source.mjs', 'other.mjs'], environment: 'local' },
    authorization: { applicationChanges: true, testExecution: checks },
    security: { assessment: security ? 'required' : 'not-required', reason: 'Synthetic fixture with explicit test boundaries.',
      areas: security ? ['untrusted-input'] : [] },
    budget: { maxTaskDispatches: dispatches, maxToolCallsPerTask: toolCalls, maxReworkRounds: rounds },
    ...(checks ? { checks: [{ id: 'value-check', command: [process.execPath, 'check.mjs'], timeoutSeconds: 2 }] } : {}),
    ...(coverage ? { acceptanceCriteria: [{ id: 'value-three', description: 'The exported value equals 3.', checkIds: unmapped ? [] : ['value-check'] }] } : {}) };
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan), executionRoot = path.join(directory, 'execution');
  const seen = [];
  const state = () => json(path.join(executionRoot, 'state.json'));
  return { root, config, plan, directory, executionRoot, log, seen, state,
    async run({ rejectThrough = 1, rejectStage = 'review', mutate, ...options } = {}) {
      return executePlan(plan, directory, { preflight, ...options, worker: async (input, workerOptions) => {
        seen.push(structuredClone(input));
        const source = input.context.files.find((file) => file.path === 'source.mjs');
        const evidence = [{ path: source.path, line: 1, hash: source.hash }];
        const rejecting = input.task.id === rejectStage && input.task.attempt <= rejectThrough;
        const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
          outcome: rejecting ? 'findings' : 'delivered', findings: rejecting ? [{ severity: 'high',
            message: `Synthetic candidate ${input.task.attempt} requires revision.`, evidence }] : [],
          questions: [], limitations: ['Synthetic scoped evidence only; full-project delivery remains unverified.'],
          artifacts: input.task.outputs.map((type) => {
            let content = 'Synthetic bounded artifact.';
            if (type === 'integration-register') content = emptyIntegrationContent(input);
            if (type === 'finding-dispositions') content = JSON.stringify({ candidateRevision: input.candidate.revision,
              findings: input.task.rework.findings.filter((finding) => finding.stage === input.task.id).map((finding) => ({
                id: finding.id, status: rejecting ? 'unresolved' : 'resolved', evidence, notes: 'Examined the current candidate.' })) });
            if (type === 'acceptance-coverage') content = JSON.stringify({ candidateRevision: input.candidate.revision,
              criteria: input.acceptanceCriteria.map((criterion) => {
                const records = criterion.checkIds.map((id) => input.checkEvidence.find((record) => record.call.arguments.id === id));
                return { id: criterion.id, status: !records.length ? 'unverified'
                  : records.every((record) => record.output.output.status === 'passed') ? 'passed' : 'failed',
                evidenceRevisions: records.map((record) => record.revision), notes: 'The configured assertion covers this synthetic criterion.' };
              }) });
            return { type, content };
          }) };
        if (input.task.id === 'implement') result.changes = [{ path: source.path, beforeHash: source.hash,
          content: `export const value = ${input.task.attempt + 1};\n` }, ...(input.task.attempt === 1 ? [{
          path: 'other.mjs', beforeHash: input.context.files.find((file) => file.path === 'other.mjs').hash,
          content: 'export const extra = 2;\n' }] : [])];
        const replacement = await mutate?.(result, input, workerOptions);
        return { result: replacement ?? result, usage: { input_tokens: 5, output_tokens: 2 } };
      } });
    } };
}

test('feature and fix rework preserve earlier changes, independent dispositions and final application evidence', async (t) => {
  for (const workflow of ['feature', 'fix']) {
    const f = fixture(t, { workflow, security: true, domain: 'adobe-commerce' });
    const execution = await f.run();
    assert.equal(execution.executionStatus, 'completed');
    assert.equal(execution.qualityOutcome, 'limited');
    assert.equal(execution.candidates.length, 2);
    assert.equal(execution.qualityHistory[0].status, 'rejected');
    assert.equal(execution.quality.status, 'ready');
    assert.equal(execution.quality.deliveryAccepted, false);
    assert.equal(execution.quality.dispositions[0].id, execution.qualityHistory[0].findings[0].id);
    assert.equal(execution.quality.dispositions[0].status, 'resolved');
    const second = f.seen.find((input) => input.task.id === 'implement' && input.task.attempt === 2);
    assert.match(second.context.files.find((file) => file.path === 'source.mjs').content, /value = 2/);
    assert.equal(second.candidate.revision, execution.candidates[0].revision);
    assert.equal(second.task.rework.findings[0].candidateRevision, execution.candidates[0].revision);
    const registers = f.seen.filter((input) => input.task.id !== 'profile')
      .map((input) => input.task.inputs.artifacts.find((artifact) => artifact.type === 'integration-register').revision);
    assert.equal(new Set(registers).size, 1, 'original discovery revision is preserved across rounds');
    for (const stage of ['review', 'validate', 'security']) {
      const current = f.seen.find((input) => input.task.id === stage && input.task.attempt === 2);
      assert.equal(current.candidate.revision, execution.candidate.revision);
      assert.equal(current.task.inputs.artifacts.find((artifact) => artifact.id === 'implement/implementation').revision,
        digest(JSON.stringify(json(path.join(f.executionRoot, 'implement.attempt-2.result.json')).artifacts[0])));
    }
    assert.equal(execution.budget.usedTaskDispatches, f.seen.length);
    assert.equal(execution.usage.inputTokens, f.seen.length * 5);
    assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
    assert.equal(inspectPlan(f.directory).acceptance.candidateRevision, execution.candidate.revision);
    assert.equal(inspectPlan(f.directory).reworkRoundsUsed, 1);
    assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
    assert.equal(existsSync(path.join(f.directory, 'application')), false);
    assert.equal(applyCandidate(f.directory).applicationStatus, 'applied');
    assert.equal(readFileSync(path.join(f.root, 'source.mjs'), 'utf8'), 'export const value = 3;\n');
    assert.equal(readFileSync(path.join(f.root, 'other.mjs'), 'utf8'), 'export const extra = 2;\n');
    assert.equal(applyCandidate(f.directory).applicationStatus, 'already-applied');
    assert.match(readFileSync(path.join(f.executionRoot, 'candidate.patch'), 'utf8'), /value = 2/);
  }
});

test('zero rounds never rework; one and two rounds stop at their configured rejection limit', async (t) => {
  for (const rounds of [0, 1, 2]) {
    const f = fixture(t, { rounds });
    const execution = await f.run({ rejectThrough: 3 });
    assert.equal(execution.candidates.length, rounds + 1);
    assert.equal(execution.executionStatus, rounds === 0 ? 'completed' : 'blocked');
    assert.equal(execution.quality.status, 'rejected');
    assert.equal(execution.quality.attempt, rounds + 1);
    assert.throws(() => applyCandidate(f.directory, { check: true }));
    assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
  }
  const f = fixture(t, { rounds: 2 });
  const execution = await f.run({ rejectThrough: 2 });
  assert.equal(execution.executionStatus, 'completed');
  assert.equal(execution.candidates.length, 3);
  assert.equal(execution.quality.dispositions.length, 2, 'every unresolved prior finding receives a disposition');
  assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
});

test('passing first attempts never schedule additional rounds or claim delivery acceptance', async (t) => {
  const f = fixture(t, { rounds: 2 });
  const execution = await f.run({ rejectThrough: 0 });
  assert.equal(execution.candidates.length, 1);
  assert.equal(execution.quality.coverage, 'not-configured');
  assert.equal(execution.quality.deliveryAccepted, false);
  assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
});

test('QA and activated security independently drive and disposition their own revision findings', async (t) => {
  for (const rejectStage of ['validate', 'security']) {
    const f = fixture(t, { security: true });
    const execution = await f.run({ rejectStage });
    assert.equal(execution.qualityHistory[0].findings[0].stage, rejectStage);
    assert.equal(execution.quality.dispositions[0].status, 'resolved');
    assert.ok(f.seen.find((input) => input.task.id === rejectStage && input.task.attempt === 2)
      .task.outputs.includes('finding-dispositions'));
    assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
  }
});

test('cumulative revision can revert one file while preserving other changes; a full revert is refused', async (t) => {
  const f = fixture(t);
  const execution = await f.run({ mutate(result, input) {
    if (input.task.id === 'implement' && input.task.attempt === 2) result.changes.push({
      path: 'other.mjs', beforeHash: input.context.files.find((file) => file.path === 'other.mjs').hash,
      content: 'export const extra = 1;\n' });
  } });
  assert.deepEqual(execution.candidate.changedPaths, ['source.mjs']);
  assert.equal(applyCandidate(f.directory).applicationStatus, 'applied');
  assert.equal(readFileSync(path.join(f.root, 'other.mjs'), 'utf8'), 'export const extra = 1;\n');
  const reverted = fixture(t);
  await assert.rejects(reverted.run({ mutate(result, input) {
    if (input.task.id === 'implement' && input.task.attempt === 2) result.changes = ['source.mjs', 'other.mjs'].map((name) => ({
      path: name, beforeHash: input.context.files.find((file) => file.path === name).hash,
      content: name === 'source.mjs' ? 'export const value = 1;\n' : 'export const extra = 1;\n' }));
  } }), /at least one replacement/);
  assert.equal(snapshotRepository(reverted.root).identity, reverted.plan.snapshot.identity);
});

test('failed configured checks rework once per new candidate and QA broker reads cached evidence', async (t) => {
  const f = fixture(t, { checks: true, coverage: true });
  const execution = await f.run({ rejectThrough: 0, mutate(result, input) {
    if (input.task.id === 'validate' && !input.toolHistory.length) return { kind: 'tool', inputRevision: input.inputRevision,
      call: { name: 'check.run', arguments: { id: 'value-check' } }, result: null };
    if (input.task.id === 'validate') assert.deepEqual(input.toolHistory[0].output, input.checkEvidence[0].output);
  } });
  assert.equal(execution.executionStatus, 'completed');
  assert.equal(execution.qualityHistory[0].coverage, 'failed');
  assert.equal(execution.quality.coverage, 'passed');
  assert.equal(readFileSync(f.log, 'utf8'), '2\n3\n');
  const checks = [1, 2].map((attempt) => json(path.join(f.executionRoot, `${attemptPrefix('validate', attempt)}.checks.json`)));
  assert.notEqual(checks[0][0].revision, checks[1][0].revision);
  assert.equal(checks[1][0].output.output.candidateRevision, execution.candidate.revision);
  assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
  assert.equal(readFileSync(f.log, 'utf8'), '2\n3\n', 'readiness validation never reruns project commands');
});

test('unmapped criteria and semantic coverage gaps block application without automatic rework', async (t) => {
  for (const unmapped of [true, false]) {
    const f = fixture(t, { checks: true, coverage: true, unmapped });
    const execution = await f.run({ rejectThrough: 0, mutate(result, input) {
      if (input.task.id === 'validate') {
        const artifact = result.artifacts.find(({ type }) => type === 'acceptance-coverage');
        const coverage = JSON.parse(artifact.content);
        coverage.criteria[0].status = 'unverified';
        coverage.criteria[0].notes = 'The supplied check does not establish the full criterion.';
        artifact.content = JSON.stringify(coverage);
      }
    } });
    assert.equal(execution.executionStatus, 'blocked');
    assert.equal(execution.candidates.length, 1);
    assert.equal(execution.quality.coverage, 'unverified');
    assert.throws(() => applyCandidate(f.directory));
  }
});

test('acceptance coverage rejects missing criteria, stale revisions, fabricated passes and wrong check references', async (t) => {
  for (const mutateCoverage of [
    (value) => { value.criteria = []; },
    (value) => { value.candidateRevision = 'stale'; },
    (value) => { value.criteria[0].id = 'another-criterion'; },
    (value) => { value.criteria[0].status = 'passed'; },
    (value) => { value.criteria[0].evidenceRevisions = ['fabricated']; },
  ]) {
    const f = fixture(t, { checks: true, coverage: true });
    await assert.rejects(f.run({ mutate(result, input) {
      if (input.task.id === 'validate') {
        const artifact = result.artifacts.find(({ type }) => type === 'acceptance-coverage');
        const coverage = JSON.parse(artifact.content); mutateCoverage(coverage); artifact.content = JSON.stringify(coverage);
      }
    } }), /coverage|criterion|candidate|evidence/i);
    assert.equal(f.state().executionStatus, 'failed');
    assert.equal(f.state().candidates.length, 1);
  }
});

test('independent dispositions reject omitted prior findings and stale candidate citations', async (t) => {
  for (const tamper of [
    (value) => { value.findings = []; },
    (value) => { value.findings[0].id = 'invented'; },
    (value) => { value.findings[0].evidence[0].hash = 'stale'; },
    (value) => { value.findings[0].status = 'unresolved'; },
  ]) {
    const f = fixture(t);
    await assert.rejects(f.run({ mutate(result, input) {
      if (input.task.id === 'review' && input.task.attempt === 2) {
        const artifact = result.artifacts.find(({ type }) => type === 'finding-dispositions');
        const dispositions = JSON.parse(artifact.content); tamper(dispositions); artifact.content = JSON.stringify(dispositions);
      }
    } }), /finding|disposition|candidate|source/i);
    assert.equal(f.state().executionStatus, 'failed');
    assert.throws(() => applyCandidate(f.directory));
  }
});

test('material blockers and unavailable checks stop immediately rather than starting rework', async (t) => {
  const blocked = fixture(t);
  const result = await blocked.run({ mutate(result, input) { if (input.task.id === 'review') result.outcome = 'blocked'; } });
  assert.equal(result.executionStatus, 'blocked');
  assert.equal(result.candidates.length, 1);
  const unavailable = fixture(t, { checks: true });
  const config = structuredClone(unavailable.config);
  config.checks[0].command = [path.join(unavailable.root, 'missing-command')];
  const plan = createPlan(config, unavailable.plan.snapshot), directory = savePlan(plan);
  const execution = await executePlan(plan, directory, { preflight, worker: async (input) => ({ result: {
    taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision, outcome: 'delivered', findings: [], questions: [],
    limitations: ['Synthetic source only.'], artifacts: input.task.outputs.map((type) => ({ type, content: 'Synthetic artifact.' })),
    ...(input.task.id === 'implement' ? { changes: [{ path: 'source.mjs', beforeHash: input.context.files.find((file) => file.path === 'source.mjs').hash,
      content: 'export const value = 3;\n' }] } : {}),
  } }) });
  assert.equal(execution.executionStatus, 'blocked');
  assert.equal(execution.candidates.length, 1);
});

test('dispatch budgets, tool-call budgets, cancellation and stale snapshots remain cumulative stopping gates', async (t) => {
  const limited = fixture(t, { dispatches: 8 });
  await assert.rejects(limited.run(), /dispatch budget/);
  assert.equal(limited.state().budget.usedTaskDispatches, 8);
  const tools = fixture(t, { toolCalls: 1 });
  await assert.rejects(tools.run({ mutate(result, input) {
    if (input.task.id === 'implement' && !input.toolHistory.length) return { kind: 'tool', inputRevision: input.inputRevision,
      call: { name: 'source.read', arguments: { path: 'source.mjs' } }, result: null };
  } }), /tool-call budget/);
  assert.equal(tools.state().tasks.findLast((task) => task.id === 'implement').attempt, 2);
  const cancelled = fixture(t), controller = new AbortController();
  await assert.rejects(cancelled.run({ signal: controller.signal, onProgress(event) { if (event.type === 'rework.planned') controller.abort(); } }), /cancelled/);
  assert.equal(cancelled.state().executionStatus, 'cancelled');
  assert.equal(cancelled.state().candidates.length, 1);
  const stale = fixture(t);
  await assert.rejects(stale.run({ onProgress(event) {
    if (event.type === 'rework.planned') writeFileSync(path.join(stale.root, 'other.mjs'), 'concurrent edit\n');
  } }), /Repository changed/);
  assert.equal(readFileSync(path.join(stale.root, 'other.mjs'), 'utf8'), 'concurrent edit\n');
});

test('late worker results cannot bypass step deadlines on revision attempts', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.run({ stepTimeoutMs: 100, mutate: async (result, input, options) => {
    if (input.task.id === 'implement' && input.task.attempt === 2) {
      await new Promise((resolve) => setTimeout(resolve, options.timeoutMs + 20));
    }
  } }), /deadline/);
  assert.equal(f.state().executionStatus, 'failed');
  assert.equal(f.state().candidates.length, 1);
});

test('saved rounds cannot be reordered, omitted, extended or accepted using old check and gate records', async (t) => {
  for (const tamper of [
    (f) => edit(path.join(f.executionRoot, 'state.json'), (state) => { state.tasks.pop(); }),
    (f) => edit(path.join(f.executionRoot, 'state.json'), (state) => { state.tasks.push(state.tasks.at(-1)); }),
    (f) => edit(path.join(f.executionRoot, 'state.json'), (state) => { state.candidate = state.candidates[0]; }),
    (f) => edit(path.join(f.executionRoot, 'state.json'), (state) => {
      const index = state.tasks.findIndex((task) => task.attempt === 2);
      [state.tasks[index], state.tasks[index + 1]] = [state.tasks[index + 1], state.tasks[index]];
    }),
    (f) => writeFileSync(path.join(f.executionRoot, 'validate.attempt-2.checks.json'), readFileSync(path.join(f.executionRoot, 'validate.checks.json'))),
    (f) => writeFileSync(path.join(f.executionRoot, 'review.attempt-2.result.json'), readFileSync(path.join(f.executionRoot, 'review.result.json'))),
    (f) => edit(path.join(f.executionRoot, 'quality.attempt-2.json'), (quality) => { quality.candidateRevision = 'stale'; }),
  ]) {
    const f = fixture(t, { checks: true, coverage: true });
    await f.run();
    tamper(f);
    assert.throws(() => applyCandidate(f.directory, { check: true }));
    assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
    assert.equal(readFileSync(f.log, 'utf8'), '2\n3\n');
  }
});

test('friendly previews opt into rework per run and reports select the final candidate while retaining history', async (t) => {
  const f = fixture(t);
  saveProject(f.root, { platform: 'codex', paths: ['source.mjs', 'other.mjs'] });
  const output = sink(), error = sink();
  const preview = await runCommerce(['adobe', 'fix', 'Set the value to 3', '--write', 'source.mjs', '--rework-rounds', '2', '--preview', '--json'],
    { cwd: f.root, input: { isTTY: false }, output, error });
  assert.equal(preview.plan.config.budget.maxReworkRounds, 2);
  assert.equal(JSON.parse(output.content).config.budget.maxReworkRounds, 2);
  assert.equal(friendlyRequest('fix', { platform: 'codex', paths: ['source.mjs'], writePaths: ['source.mjs'], description: 'Fix it.' }).budget.maxReworkRounds, 0);
  await assert.rejects(runCommerce(['adobe', 'discovery', '--rework-rounds', '1', '--preview'],
    { cwd: f.root, input: { isTTY: false }, output: sink(), error: sink() }), /fix\/feature only/);
  await f.run();
  saveLatestRun(f.root, f.plan.runId);
  const report = await runCommerce(['report', '--json'], { cwd: f.root, input: { isTTY: false }, output: sink(), error: sink() });
  assert.equal(report.record.candidate.attempt, 2);
  assert.equal(report.record.acceptance.status, 'ready');
  assert.equal(report.record.results.filter((result) => result.stage === 'review').length, 2);
  assert.match(renderSummary(report.record), /Findings: 0/);
  assert.match(renderSummary(report.record), /proposal gate: ready/);
  assert.match(renderReport(report.record), /Independent review \(attempt 2\)/);
});

test('invalid rework and acceptance configuration cannot weaken the existing scope', (t) => {
  const f = fixture(t);
  for (const maxReworkRounds of [-1, 3, 0.5]) assert.throws(() => createPlan({ ...f.config,
    budget: { ...f.config.budget, maxReworkRounds } }, f.plan.snapshot));
  assert.throws(() => createPlan({ ...f.config, workflow: 'review', authorization: { applicationChanges: false, testExecution: false } }, f.plan.snapshot), /Rework/);
  for (const acceptanceCriteria of [[], [{ id: 'one', description: 'Unknown command.', checkIds: ['missing'] }],
    [{ id: 'one', description: 'First.', checkIds: [] }, { id: 'one', description: 'Duplicate.', checkIds: [] }]]) {
    assert.throws(() => createPlan({ ...f.config, acceptanceCriteria }, f.plan.snapshot), /criterion|criteria/i);
  }
});
