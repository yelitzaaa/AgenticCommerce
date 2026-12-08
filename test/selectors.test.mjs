import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { runCopilot, verifyCopilotCapabilities } from '../src/copilot.mjs';
import { runClaude, verifyClaudeCapabilities } from '../src/claude.mjs';
import { executionAdapter } from '../src/platforms.mjs';
import { createPlan } from '../src/planner.mjs';
import { taskInput } from '../src/worker-contract.mjs';

const example = JSON.parse(readFileSync(new URL('../examples/review.json', import.meta.url), 'utf8'));
const config = () => {
  const value = structuredClone(example);
  delete value.domain;
  delete value.platform;
  return value;
};
const snapshot = { root: '/synthetic', baseRevision: null, identity: 'synthetic-candidate', fileCount: 0 };
const context = { files: [], revision: 'synthetic-context' };

test('selectors default to generic/codex and CLI overrides equal JSON selections', () => {
  const defaults = createPlan(config(), snapshot);
  assert.equal(defaults.domain, 'generic');
  assert.equal(defaults.platform, 'codex');
  assert.equal(defaults.client, 'codex');
  assert.equal(defaults.domainProfile, null);
  for (const platform of ['copilot', 'claude']) {
    const selected = { domain: 'adobe-commerce', platform };
    const json = createPlan({ ...selected, ...config() }, snapshot);
    const overridden = createPlan({ ...config(), domain: 'generic', platform: 'codex' }, snapshot, selected);
    assert.equal(json.requestRevision, overridden.requestRevision);
    assert.deepEqual(json.config, overridden.config);
    assert.equal(overridden.client, platform);
    assert.equal(overridden.tasks[0].platform, platform);
    assert.notEqual(createPlan({ ...config(), platform }, snapshot).requestRevision, defaults.requestRevision);
  }
  assert.notEqual(createPlan({ ...config(), domain: 'adobe-commerce' }, snapshot).requestRevision, defaults.requestRevision);
});

test('selectors reject unknown and null domain/platform values', () => {
  for (const invalid of [{ domain: 'adobeCommerce' }, { domain: null }, { platform: 'unknown' }, { platform: null }]) {
    assert.throws(() => createPlan({ ...config(), ...invalid }, snapshot), /Supported/);
  }
  assert.throws(() => executionAdapter('unknown'), /Unsupported execution platform/);
  assert.throws(() => executionAdapter(null), /Unsupported execution platform/);
});

test('domain guidance is role-specific, version-bound, and cannot expand permissions', () => {
  const generic = createPlan(config(), snapshot);
  const commerce = createPlan({ ...config(), domain: 'adobe-commerce' }, snapshot);
  const genericInput = taskInput(generic, generic.tasks[0], context, []);
  const commerceInput = taskInput(commerce, commerce.tasks[0], context, []);
  assert.equal(genericInput.guidance, null);
  assert.equal(commerceInput.guidance.id, 'adobe-commerce');
  assert.equal(commerceInput.guidance.revision, commerce.domainProfile.revision);
  assert.ok(commerceInput.guidance.common.length && commerceInput.guidance.role.length);
  assert.equal(Object.hasOwn(commerceInput.guidance, 'roles'), false);
  assert.equal(Object.hasOwn(commerceInput.task, 'guidance'), false);
  assert.deepEqual(commerceInput.task.scope.actions, genericInput.task.scope.actions);
  assert.deepEqual(commerce.tasks.map((task) => task.scope.actions), generic.tasks.map((task) => task.scope.actions));
  commerce.tasks[0].guidance.common.push('Unauthorized changed guidance');
  assert.throws(() => taskInput(commerce, commerce.tasks[0], context, []), /does not match/);
  commerce.domainProfile.revision = 'stale';
  assert.throws(() => taskInput(commerce, commerce.tasks[0], context, []), /changed since planning/);
});

test('alternative platforms select their own adapters and inconsistent selectors cannot create state', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-selectors-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let calls = 0;
  const failIfCalled = async () => { calls++; throw new Error('Codex must not launch'); };
  for (const [platform, worker, preflight] of [
    ['copilot', runCopilot, verifyCopilotCapabilities],
    ['claude', runClaude, verifyClaudeCapabilities],
  ]) {
    const target = path.join(directory, `${platform}-never-created`);
    const plan = createPlan({ ...config(), platform }, snapshot);
    assert.equal(executionAdapter(platform).worker, worker);
    assert.equal(executionAdapter(platform).preflight, preflight);
    assert.notEqual(executionAdapter(platform).worker, executionAdapter('codex').worker);
    plan.client = 'codex';
    await assert.rejects(executePlan(plan, target, { preflight: failIfCalled, worker: failIfCalled }), /selectors are inconsistent/);
    assert.equal(existsSync(target), false);
  }
  assert.equal(calls, 0);
});

test('CLI persists effective selectors and rejects missing platform auth before reading a repository', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-cli-selectors-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const request = path.join(directory, 'request.json');
  writeFileSync(request, JSON.stringify({ ...config(), workflow: 'planning', domain: 'generic', platform: 'codex',
    budget: { maxTaskDispatches: 8, maxReworkRounds: 0 } }));
  const command = new URL('../bin/agentic-commerce.mjs', import.meta.url).pathname;
  for (const [platform, authentication] of [['copilot', 'COPILOT_GITHUB_TOKEN'], ['claude', 'ANTHROPIC_API_KEY']]) {
    const planned = spawnSync(process.execPath, [command, 'plan', request, '--domain', 'adobe-commerce', '--platform', platform], { encoding: 'utf8' });
    assert.equal(planned.status, 0, planned.stderr);
    const plan = JSON.parse(planned.stdout);
    assert.equal(plan.domain, 'adobe-commerce');
    assert.equal(plan.platform, platform);
    assert.equal(plan.config.platform, platform);
    for (const catalog of ['skills', 'tools']) {
      const listed = spawnSync(process.execPath, [command, catalog, '--platform', platform], { encoding: 'utf8' });
      assert.equal(listed.status, 0, listed.stderr);
      assert.equal(JSON.parse(listed.stdout).platform, platform);
      assert.ok(JSON.parse(listed.stdout)[catalog].length);
    }
    const env = { ...process.env };
    delete env[authentication];
    const refused = spawnSync(process.execPath, [command, 'run', request, '--repo', path.join(directory, 'absent-repository'), '--platform', platform], { encoding: 'utf8', env });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`requires ${authentication}`));
    assert.doesNotMatch(refused.stderr, /Saved:|Running:|fatal:/);
  }
});
