import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateToolRoster } from '../src/capabilities.mjs';
import { codexArguments, runCodex, workerEnvironment } from '../src/codex.mjs';
import { collectContext } from '../src/context.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { digest, snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { taskInput, validateResult } from '../src/worker-contract.mjs';

function fixture(t, workflow = 'review') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-executor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.js'), 'export const value = 1;\n');
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve unrelated work.\n');
  const config = { version: 1, workflow, request: 'Review the supplied synthetic fixture.',
    scope: { paths: ['source.js'], environment: 'local' },
    authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic fixture without trust-boundary changes.', areas: [] },
    budget: { maxTaskDispatches: 8, maxReworkRounds: 0 } };
  return { root, config };
}

const preflight = async () => ({ version: 'stub', tools: [], mode: 'context-only' });
const resultFor = (input) => ({
  taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type, content: 'Synthetic bounded artifact.' })),
  findings: [], questions: [], limitations: ['Only supplied context examined; no tests executed.'],
});
const worker = async (input) => ({ result: resultFor(input), usage: { input_tokens: 10, output_tokens: 2 }, events: [] });

test('capability profile blocks action tools and strips ambient credentials', () => {
  assert.deepEqual(validateToolRoster([]), []);
  for (const name of ['apply_patch', 'exec_command', 'view_image', 'mcp__service__read', 'create_goal', 'request_user_input']) {
    assert.throws(() => validateToolRoster([{ type: 'function', name }]), /outside/);
  }
  assert.deepEqual(workerEnvironment({ PATH: '/bin', HOME: '/original', CODEX_HOME: '/original-codex', OPENAI_API_KEY: 'secret', GITHUB_TOKEN: 'secret', NODE_OPTIONS: 'unsafe' }),
    { PATH: '/bin', HOME: '/original', CODEX_HOME: '/original-codex' });
  const args = codexArguments('/synthetic', { model: 'synthetic-model' });
  assert.ok(args.includes('--ignore-user-config') && args.includes('--no-daemon'));
  assert.ok(args.includes('shell_tool') && args.includes('read-only') && args.includes('web_search="disabled"'));
});

test('context excludes sensitive paths and symlinks before dispatch', (t) => {
  const { root, config } = fixture(t);
  writeFileSync(path.join(root, '.env'), 'SECRET=private');
  config.scope.paths = ['.env'];
  assert.throws(() => collectContext(createPlan(config, snapshotRepository(root))), /Sensitive/);
  symlinkSync(path.join(root, 'source.js'), path.join(root, 'linked.js'));
  config.scope.paths = ['linked.js'];
  assert.throws(() => collectContext(createPlan(config, snapshotRepository(root))), /Symlinks/);
  config.scope.paths = ['.'];
  assert.throws(() => collectContext(createPlan(config, snapshotRepository(root))), /individual files|included in the Git snapshot/);
});

test('context rejects invalid UTF-8 before any replacement proposal', (t) => {
  const { root, config } = fixture(t);
  writeFileSync(path.join(root, 'source.js'), Buffer.from([0xff, 0x61]));
  assert.throws(() => collectContext(createPlan(config, snapshotRepository(root))), /Lossy UTF-8/);
});

test('result validation rejects changed inputs and fabricated source citations', (t) => {
  const { root, config } = fixture(t);
  const plan = createPlan(config, snapshotRepository(root));
  const input = taskInput(plan, plan.tasks[0], collectContext(plan), []);
  assert.throws(() => validateResult({ ...resultFor(input), inputRevision: 'stale' }, input), /exact task/);
  const finding = { severity: 'high', message: 'Synthetic finding', evidence: [{ path: 'outside.js', line: 1, hash: 'made-up' }] };
  assert.throws(() => validateResult({ ...resultFor(input), outcome: 'findings', findings: [finding] }, input), /outside/);
});

test('executor persists versioned handoffs and preserves source contents', async (t) => {
  const { root, config } = fixture(t);
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  const seen = [];
  const state = await executePlan(plan, directory, { preflight, worker: async (input) => {
    seen.push(input);
    return worker(input);
  } });
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'limited');
  assert.equal(state.budget.usedTaskDispatches, 2);
  assert.equal(state.usage.reportedTasks, 2);
  assert.ok(seen[1].task.inputs.artifacts.every((artifact) => typeof artifact.revision === 'string' && artifact.content));
  assert.equal(seen[1].task.budget.usedTaskDispatches, 2);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(inspectPlan(directory).executionStatus, 'completed');
  await assert.rejects(executePlan(plan, directory, { preflight, worker }), /EEXIST/);
});

test('planning executor resolves requirements, design, and multi-artifact outputs', async (t) => {
  const { root, config } = fixture(t, 'planning');
  const plan = createPlan(config, snapshotRepository(root));
  const inputs = [];
  const state = await executePlan(plan, savePlan(plan), { preflight, worker: async (input) => {
    inputs.push(input);
    return worker(input);
  } });
  assert.deepEqual(state.tasks.map((task) => task.id), ['profile', 'requirements', 'design', 'backlog']);
  assert.equal(state.budget.usedTaskDispatches, 4);
  assert.equal(state.artifacts.length, 5);
  assert.ok(inputs.slice(1).every((input) => input.task.inputs.artifacts.every((artifact) => artifact.revision && artifact.content)));
});

test('planning carries blocked design gaps into work plan and security without rewriting the result', async (t) => {
  const { root, config } = fixture(t, 'planning');
  config.security.assessment = 'unknown';
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  const inputs = [], progress = [];
  let blocked;
  const state = await executePlan(plan, directory, { preflight, onProgress: (event) => progress.push(event), worker: async (input) => {
    inputs.push(input);
    const result = resultFor(input);
    if (input.task.id === 'design') {
      result.outcome = 'blocked';
      result.artifacts[0].content = 'ERP order acknowledgment contract is missing. Owner: unassigned; confirm it before implementation.';
      result.questions = ['Who owns the ERP order acknowledgment contract?'];
      blocked = result;
    }
    return { result };
  } });
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'findings');
  assert.deepEqual(state.tasks.map((task) => task.id), ['profile', 'requirements', 'design', 'backlog', 'security']);
  assert.equal(state.tasks.find((task) => task.id === 'design').outcome, 'blocked');
  const saved = JSON.parse(readFileSync(path.join(directory, 'execution', 'design.result.json')));
  assert.deepEqual(saved, { stage: 'design', ...blocked, usage: null });
  const expected = { id: 'design/technical-design', revision: digest(JSON.stringify(blocked.artifacts[0])), ...blocked.artifacts[0] };
  for (const id of ['backlog', 'security']) {
    assert.deepEqual(inputs.find((input) => input.task.id === id).task.inputs.artifacts
      .find((artifact) => artifact.id === expected.id), expected);
  }
  assert.equal(progress.find((event) => event.type === 'task.completed' && event.stage === 'design').continued, true);
  assert.ok(progress.filter((event) => event.type === 'task.completed' && event.stage !== 'design')
    .every((event) => event.continued !== true));
  assert.deepEqual(progress.find((event) => event.type === 'execution.finished').remainingStages, []);
  assert.equal(inspectPlan(directory).qualityOutcome, 'findings');
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
});

test('validated planning blockers continue without source findings or separate questions', async (t) => {
  const { root, config } = fixture(t, 'planning');
  const plan = createPlan(config, snapshotRepository(root));
  const progress = [];
  const state = await executePlan(plan, savePlan(plan), { preflight, onProgress: (event) => progress.push(event),
    worker: async (input) => ({ result: { ...resultFor(input), outcome: 'blocked',
      artifacts: input.task.outputs.map((type) => ({ type, content: 'Prerequisite information is missing; ownership is unassigned.' })) } }) });
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'findings');
  assert.equal(state.tasks.length, plan.tasks.length);
  assert.ok(state.tasks.every((task) => task.executionStatus === 'completed' && task.outcome === 'blocked'));
  assert.ok(progress.filter((event) => event.type === 'task.completed').every((event) => event.continued === true));
});

test('planning blockers with missing or empty required artifacts fail before later stages', async (t) => {
  for (const malformed of ['missing', 'empty']) await t.test(malformed, async (t) => {
    const { root, config } = fixture(t, 'planning');
    config.security.assessment = 'unknown';
    const plan = createPlan(config, snapshotRepository(root));
    const directory = savePlan(plan);
    const seen = [];
    await assert.rejects(executePlan(plan, directory, { preflight, worker: async (input) => {
      seen.push(input.task.id);
      const result = resultFor(input);
      if (input.task.id === 'design') {
        result.outcome = 'blocked';
        result.artifacts = malformed === 'missing' ? [] : [{ type: 'technical-design', content: '  ' }];
      }
      return { result };
    } }), /artifacts do not satisfy/);
    const state = JSON.parse(readFileSync(path.join(directory, 'execution', 'state.json')));
    assert.equal(state.executionStatus, 'failed');
    assert.deepEqual(seen, ['profile', 'requirements', 'design']);
    assert.equal(state.tasks.at(-1).executionStatus, 'failed');
    assert.ok(!state.artifacts.some((artifact) => artifact.id.startsWith('design/')));
  });
});

test('executor records invalid output and capability failures without accepting artifacts', async (t) => {
  const { root, config } = fixture(t);
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  await assert.rejects(executePlan(plan, directory, { preflight, worker: async () => ({ result: {} }) }), /invalid shape/);
  const state = JSON.parse(readFileSync(path.join(directory, 'execution', 'state.json')));
  assert.equal(state.executionStatus, 'failed');
  assert.equal(state.tasks[0].executionStatus, 'failed');
  assert.equal(state.artifacts.length, 0);
  const next = createPlan(config, snapshotRepository(root));
  const nextDirectory = savePlan(next);
  await assert.rejects(executePlan(next, nextDirectory, { preflight: async () => { throw new Error('unsupported profile'); }, worker }), /unsupported profile/);
  const failed = JSON.parse(readFileSync(path.join(nextDirectory, 'execution', 'state.json')));
  assert.equal(failed.budget.usedTaskDispatches, 0);
});

test('executor stops at blockers and invalidates results when source changes', async (t) => {
  const { root, config } = fixture(t);
  const plan = createPlan(config, snapshotRepository(root));
  const state = await executePlan(plan, savePlan(plan), { preflight, worker: async (input) => ({ result: { ...resultFor(input), outcome: 'blocked' } }) });
  assert.equal(state.executionStatus, 'blocked');
  assert.equal(state.tasks.length, 1);
  const next = createPlan(config, snapshotRepository(root));
  const directory = savePlan(next);
  await assert.rejects(executePlan(next, directory, { preflight, worker: async (input) => {
    writeFileSync(path.join(root, 'source.js'), 'changed\n');
    return worker(input);
  } }), /results are stale/);
  const failed = JSON.parse(readFileSync(path.join(directory, 'execution', 'state.json')));
  assert.equal(failed.executionStatus, 'failed');
  assert.equal(failed.qualityOutcome, 'not-assessed');
});

test('adapter rejects tool activity, deadlines, and changed model metadata', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-adapter-'));
  const previousPath = process.env.PATH;
  t.after(() => { process.env.PATH = previousPath; rmSync(directory, { recursive: true, force: true }); });
  const executable = path.join(directory, 'codex');
  writeFileSync(executable, `#!${process.execPath}\nconsole.log(JSON.stringify({type:'item.started',item:{type:'command_execution'}}));setInterval(()=>{},1000);\n`, { mode: 0o700 });
  process.env.PATH = `${directory}${path.delimiter}${previousPath}`;
  const capabilities = { model: 'synthetic', catalog: { models: [] }, catalogRevision: digest(JSON.stringify({ models: [] })) };
  const input = { task: { taskId: 'synthetic/profile', role: 'orchestrator', outputs: ['project-profile'] }, inputRevision: 'synthetic' };
  await assert.rejects(runCodex(input, { capabilities, timeoutMs: 1000 }), /Unexpected worker tool activity/);
  writeFileSync(executable, `#!${process.execPath}\nsetInterval(()=>{},1000);\n`);
  await assert.rejects(runCodex(input, { capabilities, timeoutMs: 50 }), /deadline/);
  assert.throws(() => runCodex(input, { capabilities: { ...capabilities, catalogRevision: 'changed' } }), /changed verified model/);
  const controller = new AbortController();
  const cancelled = runCodex(input, { capabilities, timeoutMs: 1000, signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
});

function proposalFor(input) {
  const result = resultFor(input);
  if (input.task.id === 'implement') {
    const source = input.context.files.find((file) => file.path === 'source.js');
    result.changes = [{ path: source.path, beforeHash: source.hash, content: 'export const value = 2;\n' }];
  }
  return result;
}

test('feature proposals give independent review QA and security the same candidate and criteria', async (t) => {
  const { root, config } = fixture(t, 'feature');
  config.authorization.applicationChanges = true;
  config.security.assessment = 'required';
  config.budget.maxTaskDispatches = 10;
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  const seen = [];
  const state = await executePlan(plan, directory, { preflight, worker: async (input) => {
    seen.push(input);
    return { result: proposalFor(input), events: [] };
  } });
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'limited');
  assert.equal(state.candidate.status, 'proposed');
  assert.deepEqual(state.candidate.changedPaths, ['source.js']);
  assert.equal(state.tasks.length, 9);
  assert.equal(seen.filter((input) => input.task.scope.actions.includes('patch.propose')).length, 1);
  for (const id of ['review', 'validate', 'security', 'summary']) {
    const input = seen.find((entry) => entry.task.id === id);
    assert.equal(input.candidate.revision, state.candidate.revision);
    assert.equal(input.task.inputs.candidateRevision, state.candidate.revision);
    assert.equal(input.context.revision, state.candidate.contextRevision);
    assert.equal(input.context.files.find((file) => file.path === 'source.js').content, 'export const value = 2;\n');
    assert.equal(input.candidate.changes[0].before, 'export const value = 1;\n');
    assert.ok(['requirements/requirements', 'design/technical-design'].every((reference) => input.task.inputs.artifacts.some((artifact) => artifact.id === reference && artifact.revision)));
  }
  assert.equal(readFileSync(path.join(root, 'source.js'), 'utf8'), 'export const value = 1;\n');
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(inspectPlan(directory).candidate.revision, state.candidate.revision);
  assert.match(readFileSync(state.candidate.patch, 'utf8'), /\+export const value = 2/);
  writeFileSync(state.candidate.patch, 'corrupted patch\n');
  assert.throws(() => inspectPlan(directory), /candidate or patch is inconsistent/);
});

test('fix proposal stops at a blocked implementation without dispatching review or creating a candidate', async (t) => {
  const { root, config } = fixture(t, 'fix');
  config.authorization.applicationChanges = true;
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  const state = await executePlan(plan, directory, { preflight, worker: async (input) => ({ result: input.task.id === 'implement'
    ? { ...resultFor(input), outcome: 'blocked', changes: [] } : resultFor(input) }) });
  assert.equal(state.executionStatus, 'blocked');
  assert.equal(state.candidate, undefined);
  assert.deepEqual(state.tasks.map((task) => task.id), ['profile', 'reproduce', 'investigate', 'implement']);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
});

test('feature design blockers still stop before work planning or implementation', async (t) => {
  const { root, config } = fixture(t, 'feature');
  config.authorization.applicationChanges = true;
  const plan = createPlan(config, snapshotRepository(root));
  const progress = [];
  const state = await executePlan(plan, savePlan(plan), { preflight, onProgress: (event) => progress.push(event),
    worker: async (input) => ({ result: { ...resultFor(input), ...(input.task.id === 'design' ? { outcome: 'blocked' } : {}) } }) });
  assert.equal(state.executionStatus, 'blocked');
  assert.equal(state.qualityOutcome, 'blocked');
  assert.deepEqual(state.tasks.map((task) => task.id), ['profile', 'requirements', 'design']);
  assert.equal(state.candidate, undefined);
  assert.ok(progress.filter((event) => event.type === 'task.completed').every((event) => event.continued !== true));
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
});

test('candidate review rejects findings tied to the original source hash', async (t) => {
  const { root, config } = fixture(t, 'fix');
  config.authorization.applicationChanges = true;
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  await assert.rejects(executePlan(plan, directory, { preflight, worker: async (input) => {
    const result = proposalFor(input);
    if (input.task.id === 'review') {
      result.outcome = 'findings';
      result.findings = [{ severity: 'high', message: 'Stale synthetic citation.', evidence: [{
        path: 'source.js', line: 1, hash: input.candidate.changes[0].beforeHash,
      }] }];
    }
    return { result };
  } }), /outside the supplied source/);
  const state = JSON.parse(readFileSync(path.join(directory, 'execution', 'state.json')));
  assert.equal(state.executionStatus, 'failed');
  assert.equal(state.qualityOutcome, 'not-assessed');
  assert.equal(state.tasks.find((task) => task.id === 'review').executionStatus, 'failed');
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
});
