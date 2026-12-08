import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCandidate, validateChanges } from '../src/candidate.mjs';
import { collectContext } from '../src/context.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { digest, snapshotRepository } from '../src/snapshot.mjs';
import { savePlan } from '../src/store.mjs';
import { resultSchema, taskInput, validateResult } from '../src/worker-contract.mjs';

function fixture(t, workflow = 'feature') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-candidate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  const files = {
    'source.js': 'export const value = 1;\n',
    'lib/café file.js': 'export const label = "avant";\n',
    'no-newline.txt': 'old final line',
    'empty.txt': '',
    'emptied.txt': 'remove this line\n',
    'odd "name"\tline\n.txt': 'old filename content\n',
    'untouched.txt': 'keep this text\n',
    'AGENTS.md': 'Preserve unrelated work.\n',
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  chmodSync(path.join(root, 'source.js'), 0o755);
  const config = {
    version: 1, workflow, request: 'Propose a bounded change to this synthetic fixture.',
    scope: { paths: Object.keys(files).filter((name) => name !== 'AGENTS.md'), environment: 'local' },
    authorization: { applicationChanges: true, testExecution: false },
    security: { assessment: 'required', reason: 'Exercise the independent security candidate handoff.', areas: ['untrusted-input'] },
    budget: { maxTaskDispatches: 16, maxReworkRounds: 0 },
  };
  const plan = createPlan(config, snapshotRepository(root));
  return { root, files, plan, context: collectContext(plan) };
}

const replacement = (context, name = 'source.js', content = 'export const value = 2;\n') => ({
  path: name, beforeHash: context.files.find((file) => file.path === name).hash, content,
});

const prerequisites = (plan, task) => task.dependsOn.map((id) => ({
  stage: id,
  artifacts: plan.tasks.find((stage) => stage.id === id).outputs.map((type) => ({ type, content: `Synthetic ${type} artifact.` })),
}));

const resultFor = (input) => ({
  taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
  outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type, content: 'Synthetic bounded artifact.' })),
  findings: [], questions: [], limitations: ['Only supplied context examined; changes are unapplied and tests were not executed.'],
});

test('replacement validation requires canonical explicit existing paths and frozen original hashes', (t) => {
  const { plan, context } = fixture(t);
  const good = replacement(context);
  const validate = (changes) => validateChanges(changes, { paths: plan.config.scope.paths, context });
  assert.doesNotThrow(() => validate([good]));
  const cases = [
    ['an automatically included instruction file', replacement(context, 'AGENTS.md', 'Changed instructions.\n')],
    ['an out-of-scope file', { ...good, path: 'outside.js' }],
    ['an absolute path', { ...good, path: '/source.js' }],
    ['a noncanonical path', { ...good, path: './source.js' }],
    ['a traversal alias', { ...good, path: 'lib/../source.js' }],
    ['a stale original hash', { ...good, beforeHash: digest('stale source') }],
    ['unchanged bytes', { ...good, content: context.files.find((file) => file.path === good.path).content }],
    ['an unexpected property', { ...good, afterHash: 'worker-selected-hash' }],
    ['a missing property', { path: good.path, content: good.content }],
    ['a non-string replacement', { ...good, content: 42 }],
    ['a NUL byte', { ...good, content: 'invalid\0content' }],
    ['an unmatched high surrogate', { ...good, content: '\ud800' }],
    ['an unmatched low surrogate', { ...good, content: '\udc00' }],
  ];
  for (const [label, change] of cases) assert.throws(() => validate([change]), label);
  assert.throws(() => validate([good, { ...good }]), 'duplicate replacement paths');
  assert.throws(() => validate([replacement(context, 'source.js', 'x'.repeat(64 * 1024 + 1))]), 'oversized candidate bytes');
  assert.throws(() => validate([
    replacement(context, 'source.js', 'é'.repeat(17 * 1024)),
    replacement(context, 'no-newline.txt', 'é'.repeat(17 * 1024)),
  ]), 'aggregate UTF-8 bytes must be bounded, not only character counts');
});

test('candidate construction preserves its frozen base and owns deterministic revisions', (t) => {
  const { root, plan, context } = fixture(t);
  const original = JSON.stringify(context);
  const changes = [replacement(context), replacement(context, 'empty.txt', 'new text\n')];
  const candidate = createCandidate(plan, context, changes);
  const reordered = createCandidate(plan, context, [...changes].reverse());
  assert.equal(candidate.baseSnapshot, plan.snapshot.identity);
  assert.equal(candidate.baseContextRevision, context.revision);
  assert.match(candidate.revision, /^[a-f0-9]{64}$/);
  assert.equal(candidate.revision, reordered.revision);
  assert.equal(candidate.context.revision, reordered.context.revision);
  assert.notEqual(candidate.context.revision, context.revision);
  assert.equal(JSON.stringify(context), original);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(readFileSync(path.join(root, 'source.js'), 'utf8'), 'export const value = 1;\n');
  for (const proposed of changes) {
    const source = candidate.context.files.find((file) => file.path === proposed.path);
    const recorded = candidate.changes.find((change) => change.path === proposed.path);
    assert.equal(source.content, proposed.content);
    assert.equal(source.hash, digest(Buffer.from(proposed.content)));
    assert.equal(recorded.beforeHash, proposed.beforeHash);
    assert.equal(recorded.afterHash, source.hash);
    assert.equal(recorded.before, context.files.find((file) => file.path === proposed.path).content);
  }
  assert.deepEqual(candidate.context.files.find((file) => file.path === 'AGENTS.md'), context.files.find((file) => file.path === 'AGENTS.md'));
  const alternative = createCandidate(plan, context, [replacement(context, 'source.js', 'export const value = 3;\n')]);
  assert.notEqual(alternative.revision, candidate.revision);
});

test('generated patch applies exact Unicode, quoted paths, missing newlines, and empty replacements', (t) => {
  const { root, files, plan, context } = fixture(t);
  const contents = {
    'source.js': 'export const value = 2;\n',
    'lib/café file.js': 'export const label = "été";\n',
    'no-newline.txt': 'new final line',
    'empty.txt': 'created body\n',
    'emptied.txt': '',
    'odd "name"\tline\n.txt': 'quoted filename\nsecond line\n',
  };
  const candidate = createCandidate(plan, context, Object.entries(contents).map(([name, content]) => replacement(context, name, content)));
  assert.match(candidate.patch, /\\ No newline at end of file/);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  const modes = Object.fromEntries(Object.keys(files).map((name) => [name, statSync(path.join(root, name)).mode & 0o111]));
  const options = { input: candidate.patch, stdio: ['pipe', 'pipe', 'pipe'] };
  execFileSync('git', ['-C', root, 'apply', '--check', '--whitespace=nowarn', '-'], options);
  execFileSync('git', ['-C', root, 'apply', '--whitespace=nowarn', '-'], options);
  for (const [name, before] of Object.entries(files)) {
    assert.equal(readFileSync(path.join(root, name), 'utf8'), Object.hasOwn(contents, name) ? contents[name] : before, name);
    assert.equal(statSync(path.join(root, name)).mode & 0o111, modes[name], name);
  }
});

test('distinct Unicode filenames retain one canonical candidate identity in either proposal order', () => {
  const paths = ['caf\u00e9.txt', 'cafe\u0301.txt'];
  const files = paths.sort().map((name) => ({ path: name, content: 'old\n', hash: digest('old\n'), lines: 1 }));
  const context = { files, revision: digest(JSON.stringify(files)), limitations: [] };
  const plan = { snapshot: { identity: 'synthetic' }, config: { workflow: 'feature', authorization: { applicationChanges: true }, scope: { paths } } };
  const changes = paths.map((name) => ({ path: name, beforeHash: digest('old\n'), content: 'new\n' }));
  assert.equal(createCandidate(plan, context, changes).revision, createCandidate(plan, context, [...changes].reverse()).revision);
});

test('downstream role inputs bind the exact candidate and reject altered candidate records', (t) => {
  const { plan, context } = fixture(t);
  const candidate = createCandidate(plan, context, [replacement(context)]);
  for (const id of ['review', 'validate', 'security']) {
    const task = plan.tasks.find((stage) => stage.id === id);
    const input = taskInput(plan, task, candidate.context, prerequisites(plan, task), candidate);
    assert.equal(input.candidate.revision, candidate.revision);
    assert.deepEqual(input.context, candidate.context);
  }
  const review = plan.tasks.find((task) => task.id === 'review');
  const makeInput = (value, source = value.context) => taskInput(plan, review, source, prerequisites(plan, review), value);
  const original = makeInput(candidate);
  const alternative = createCandidate(plan, context, [replacement(context, 'source.js', 'export const value = 3;\n')]);
  assert.notEqual(makeInput(alternative).inputRevision, original.inputRevision);
  const invalid = [
    (value) => { value.revision = 'worker-selected-revision'; },
    (value) => { value.baseSnapshot = 'stale-snapshot'; },
    (value) => { value.changes[0].before = 'altered preimage'; },
    (value) => { value.context.files.find((file) => file.path === 'source.js').content = 'altered candidate'; },
  ];
  for (const tamper of invalid) {
    const altered = structuredClone(candidate);
    tamper(altered);
    assert.throws(() => makeInput(altered));
  }
  assert.throws(() => makeInput(candidate, context), 'original context cannot stand in for candidate context');
});

test('only implementation output accepts replacements and delivered proposals must be nonempty', (t) => {
  const { plan, context } = fixture(t);
  const task = plan.tasks.find((stage) => stage.id === 'implement');
  const input = taskInput(plan, task, context, prerequisites(plan, task));
  assert.ok(resultSchema(input).required.includes('changes'));
  const valid = { ...resultFor(input), changes: [replacement(context)] };
  assert.doesNotThrow(() => validateResult(valid, input));
  assert.throws(() => validateResult(resultFor(input), input), 'implementation changes are required');
  assert.throws(() => validateResult({ ...valid, changes: [] }, input), 'delivered implementation needs a proposal');
  assert.throws(() => validateResult({ ...valid, changes: [{ ...valid.changes[0], beforeHash: 'stale' }] }, input));
  assert.doesNotThrow(() => validateResult({ ...valid, outcome: 'blocked', changes: [] }, input));
  const profile = plan.tasks.find((stage) => stage.id === 'profile');
  const readonly = taskInput(plan, profile, context, []);
  assert.equal(resultSchema(readonly).required.includes('changes'), false);
  assert.doesNotThrow(() => validateResult(resultFor(readonly), readonly));
  assert.throws(() => validateResult({ ...resultFor(readonly), changes: [replacement(context)] }, readonly), 'read-only output cannot carry replacements');
});

test('candidate findings cite the replacement hash and reject original-source citations', (t) => {
  const { plan, context } = fixture(t);
  const candidate = createCandidate(plan, context, [replacement(context)]);
  const task = plan.tasks.find((stage) => stage.id === 'review');
  const input = taskInput(plan, task, candidate.context, prerequisites(plan, task), candidate);
  const file = candidate.context.files.find((source) => source.path === 'source.js');
  const result = { ...resultFor(input), outcome: 'findings', findings: [{
    severity: 'low', message: 'Synthetic candidate finding.', evidence: [{ path: file.path, line: 1, hash: file.hash }],
  }] };
  assert.doesNotThrow(() => validateResult(result, input));
  result.findings[0].evidence[0].hash = context.files.find((source) => source.path === file.path).hash;
  assert.throws(() => validateResult(result, input), /outside/);
});

test('missing implementation in an empty candidate can be cited at line zero only', (t) => {
  const { plan, context } = fixture(t);
  const candidate = createCandidate(plan, context, [replacement(context, 'source.js', '')]);
  const task = plan.tasks.find((stage) => stage.id === 'review');
  const input = taskInput(plan, task, candidate.context, prerequisites(plan, task), candidate);
  const result = { ...resultFor(input), outcome: 'findings', findings: [{ severity: 'high', message: 'The required export was removed.',
    evidence: [{ path: 'source.js', line: 0, hash: digest('') }] }] };
  assert.doesNotThrow(() => validateResult(result, input));
  result.findings[0].evidence[0].line = 1;
  assert.throws(() => validateResult(result, input), /outside/);
});

test('feature and fix executors hand one unapplied candidate to independent review, QA, and security', async (t) => {
  for (const workflow of ['feature', 'fix']) {
    const { root, plan } = fixture(t, workflow);
    const seen = [];
    const state = await executePlan(plan, savePlan(plan), {
      preflight: async () => ({ version: 'stub', tools: [], mode: 'context-only' }),
      worker: async (input) => {
        seen.push(input);
        const result = resultFor(input);
        if (input.task.id === 'implement') result.changes = [replacement(input.context)];
        return { result, events: [] };
      },
    });
    assert.equal(state.executionStatus, 'completed');
    assert.equal(state.qualityOutcome, 'limited');
    assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
    assert.equal(readFileSync(path.join(root, 'source.js'), 'utf8'), 'export const value = 1;\n');
    const downstream = seen.filter((input) => ['review', 'validate', 'security'].includes(input.task.id));
    assert.equal(downstream.length, 3);
    assert.equal(new Set(downstream.map((input) => input.candidate.revision)).size, 1);
    assert.ok(downstream.every((input) => input.context.files.find((file) => file.path === 'source.js').content === 'export const value = 2;\n'));
    assert.ok(seen.filter((input) => ['profile', 'requirements', 'design', 'backlog', 'reproduce', 'investigate', 'implement'].includes(input.task.id))
      .every((input) => input.candidate == null && input.context.files.find((file) => file.path === 'source.js').content === 'export const value = 1;\n'));
  }
});

test('invalid implementation proposals fail before downstream review without editing the checkout', async (t) => {
  const { root, plan } = fixture(t);
  const directory = savePlan(plan);
  const seen = [];
  await assert.rejects(executePlan(plan, directory, {
    preflight: async () => ({ version: 'stub', tools: [], mode: 'context-only' }),
    worker: async (input) => {
      seen.push(input.task.id);
      const result = resultFor(input);
      if (input.task.id === 'implement') result.changes = [{ ...replacement(input.context), beforeHash: 'stale' }];
      return { result, events: [] };
    },
  }));
  assert.ok(seen.includes('implement'));
  assert.equal(seen.some((id) => ['review', 'validate', 'security'].includes(id)), false);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  const state = JSON.parse(readFileSync(path.join(directory, 'execution', 'state.json'), 'utf8'));
  assert.equal(state.executionStatus, 'failed');
  assert.equal(state.qualityOutcome, 'not-assessed');
});
