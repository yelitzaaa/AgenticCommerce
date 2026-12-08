import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyCandidate } from '../src/apply.mjs';
import { executePlan } from '../src/executor.mjs';
import { integrationSummary } from '../src/integrations.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { formatProgress } from '../src/terminal.mjs';

const preflight = async () => ({ version: 'synthetic', tools: [], mode: 'context-only' });
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

function registerFor(input) {
  const source = input.context.files.find(({ path }) => path === 'source.mjs');
  const evidence = [{ path: source.path, hash: source.hash, line: 1 }];
  return { version: 1,
    coverage: { paths: input.context.files.map(({ path }) => path), limitations: ['Supplied synthetic notes/source only; no live connectivity checks.'] },
    integrations: [{ id: 'erp', name: 'Example ERP', category: 'erp', internalOwner: 'Commerce team', vendorOwner: null,
      documentation: ['Synthetic order API notes'], evidence,
      flows: [{ id: 'orders', name: 'Order export', source: 'Commerce', target: 'Example ERP', sourceOfTruth: 'Commerce',
        implementation: 'partial', contractStatus: 'documented', contractReferences: ['Order API v2 notes'],
        mappingStatus: 'partial', mappingReferences: ['Order mapping draft'], acceptanceCriteria: ['Export one accepted order without duplication.'], evidence }],
      environments: [{ name: 'sandbox', access: { status: 'requested', checkedAt: null, authenticationMethod: 'OAuth client credentials',
        permissions: [], networkRequirements: [], credentialReference: 'logical-reference:erp-sandbox', requestOwner: 'Platform team', evidence },
      runtime: { status: 'not-tested', checkedAt: null, flows: [], evidence: [] } }],
      unknowns: ['Vendor owner, remaining mappings, sandbox permissions/network, and runtime behavior are unverified.'],
      nextActions: [{ description: 'Confirm sandbox access and required permissions.', owner: 'Platform team', blocking: true },
        { description: 'Complete order mappings and define the sandbox acceptance test.', owner: 'Commerce team', blocking: true }] }],
    unknowns: ['Other integrations were not observed within the supplied scope.'] };
}

function fixture(t, workflow = 'planning') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-integration-workflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.mjs'), 'export const value = 1; // Synthetic ERP order export is partial; sandbox access is requested.\n');
  const config = { version: 1, domain: 'adobe-commerce', platform: 'codex', workflow,
    request: 'Discover ERP integration readiness; for feature work change only the synthetic value.',
    scope: { paths: ['source.mjs'], environment: 'local' },
    authorization: { applicationChanges: workflow === 'feature', testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic source-only evidence.', areas: [] },
    budget: { maxTaskDispatches: 12, maxReworkRounds: 0 } };
  const plan = createPlan(config, snapshotRepository(root));
  return { root, config, plan, directory: savePlan(plan) };
}

function responseFor(input, register = null) {
  const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
    outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
      content: type === 'integration-register' ? JSON.stringify(register ?? registerFor(input)) : 'Synthetic bounded artifact.' })),
    findings: [], questions: [], limitations: ['Only scoped source and supplied reports examined; live ERP access is unverified.'] };
  if (input.task.id === 'implement') result.changes = [{ path: 'source.mjs',
    beforeHash: input.context.files.find(({ path }) => path === 'source.mjs').hash, content: 'export const value = 2;\n' }];
  return { result, usage: { input_tokens: 10, output_tokens: 2 } };
}

test('Adobe discovery adds a register and exact downstream handoffs without another worker or tool', (t) => {
  const f = fixture(t);
  const generic = createPlan({ ...f.config, domain: 'generic' }, f.plan.snapshot);
  assert.equal(f.plan.tasks.length, generic.tasks.length);
  assert.deepEqual(f.plan.tasks[0].outputs, ['project-profile', 'integration-register']);
  assert.deepEqual(generic.tasks[0].outputs, ['project-profile']);
  for (const task of f.plan.tasks.slice(1)) {
    assert.ok(task.dependsOn.includes('profile'));
    assert.ok(task.inputs.artifacts.some(({ id }) => id === 'profile/integration-register'));
    assert.equal(task.inputs.integrationContractRevision, f.plan.integrationContract.revision);
  }
  assert.deepEqual(f.plan.tasks.map(({ tools }) => tools.map(({ name }) => name)), generic.tasks.map(({ tools }) => tools.map(({ name }) => name)));
});

test('planning preserves integration actions and owners independently of PM free text', async (t) => {
  const f = fixture(t), inputs = [], progress = [];
  let originalRegister, registerRevision;
  const execution = await executePlan(f.plan, f.directory, { preflight, onProgress: (event) => progress.push(event), worker: async (input) => {
    inputs.push(input);
    if (input.task.id === 'profile') originalRegister = registerFor(input);
    else {
      const artifact = input.task.inputs.artifacts.find(({ id }) => id === 'profile/integration-register');
      assert.deepEqual(JSON.parse(artifact.content), originalRegister);
      registerRevision ??= artifact.revision;
      assert.equal(artifact.revision, registerRevision);
    }
    return responseFor(input, originalRegister);
  } });
  assert.equal(execution.executionStatus, 'completed');
  assert.equal(execution.qualityOutcome, 'limited');
  assert.equal(execution.budget.usedTaskDispatches, 4);
  assert.equal(inputs.length, 4);
  assert.deepEqual(execution.integrations, integrationSummary(originalRegister));
  assert.equal(execution.integrations.blockingActions, 2);
  assert.equal(execution.integrations.followUps[0].owner, 'Platform team');
  assert.equal(execution.integrations.access.requested, 1);
  assert.equal(execution.integrations.runtime.notTested, 1);
  assert.equal(execution.integrations.verification, 'supplied-evidence-only');
  assert.deepEqual(inspectPlan(f.directory).integrations, execution.integrations);
  assert.match(formatProgress(progress.find(({ type }) => type === 'integrations.discovered')), /2 blocking actions.*live verification has not run/);
});

test('candidate handoffs retain historical register citations and inspect/apply reject edited summaries', async (t) => {
  const f = fixture(t, 'feature');
  let originalHash;
  await executePlan(f.plan, f.directory, { preflight, worker: async (input) => {
    if (input.task.id === 'profile') originalHash = input.context.files[0].hash;
    if (input.candidate) {
      const register = JSON.parse(input.task.inputs.artifacts.find(({ id }) => id === 'profile/integration-register').content);
      assert.equal(register.integrations[0].evidence[0].hash, originalHash);
      assert.notEqual(input.context.files[0].hash, originalHash);
    }
    return responseFor(input);
  } });
  assert.equal(applyCandidate(f.directory, { check: true }).applicationStatus, 'ready');
  const file = path.join(f.directory, 'execution', 'state.json');
  const state = json(file); state.integrations.blockingActions = 0;
  writeFileSync(file, JSON.stringify(state));
  assert.throws(() => inspectPlan(f.directory), /integration summary changed/);
  assert.throws(() => applyCandidate(f.directory, { check: true }), /integration summary changed/);
  assert.equal(snapshotRepository(f.root).identity, f.plan.snapshot.identity);
});

test('invalid integration artifacts stop discovery before requirements or planning can consume them', async (t) => {
  const f = fixture(t);
  await assert.rejects(executePlan(f.plan, f.directory, { preflight, worker: async (input) => {
    const register = registerFor(input);
    register.integrations[0].environments[0].runtime.status = 'reported-passed';
    return responseFor(input, register);
  } }), /Reported runtime outcomes/);
  const state = json(path.join(f.directory, 'execution', 'state.json'));
  assert.equal(state.executionStatus, 'failed');
  assert.equal(state.tasks.length, 1);
  assert.equal(state.integrations, undefined);
  assert.equal(inspectPlan(f.directory).executionStatus, 'failed');
});
