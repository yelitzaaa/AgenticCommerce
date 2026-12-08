import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { friendlyRequest, runCommerce } from '../src/friendly-cli.mjs';
import { latestRun, loadProject } from '../src/project-profile.mjs';
import { stateDirectory } from '../src/snapshot.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const source = 'app/code/Example/Module/notes.txt';
const before = 'Order export sends one order.\n';
const after = 'Order export sends each order exactly once.\n';
const cli = fileURLToPath(new URL('../bin/commerce.mjs', import.meta.url));
const wrapper = fileURLToPath(new URL('../bin/commerce', import.meta.url));
const sink = () => ({ content: '', write(text) { this.content += text; return true; } });
const runNames = (root) => existsSync(stateDirectory(root))
  ? readdirSync(stateDirectory(root)).filter((name) => /^[a-f0-9-]{36}$/.test(name)).sort() : [];
const index = (root) => execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z']);

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-friendly-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
  writeFileSync(path.join(root, source), before);
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve unrelated work.\n');
  writeFileSync(path.join(root, 'dirty.txt'), 'staged notes\n');
  execFileSync('git', ['-C', root, 'add', '--', source, 'AGENTS.md', 'dirty.txt']);
  writeFileSync(path.join(root, 'dirty.txt'), 'existing unstaged work\n');
  return { root, async call(args, options = {}) {
    const output = sink(), error = sink();
    const result = await runCommerce(args, { cwd: root, input: { isTTY: false }, output, error, ...options });
    return { ...result, stdout: output.content, stderr: error.content };
  } };
}

async function setup(f, args = []) {
  return f.call(['setup', '--repo', f.root, '--file', path.dirname(source), '--yes', ...args]);
}

function syntheticExecutor(seen = []) {
  return (plan, directory, options) => executePlan(plan, directory, { ...options,
    preflight: async () => ({ version: 'synthetic', tools: [], mode: 'context-only' }),
    worker: async (input) => {
      seen.push(structuredClone(input));
      if (input.task.id === 'profile' && !input.toolHistory.length) {
        return { result: { kind: 'tool', inputRevision: input.inputRevision,
          call: { name: 'source.read', arguments: { path: source } }, result: null },
        usage: { input_tokens: 3, output_tokens: 1 } };
      }
      const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
        outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
          content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic bounded artifact.' })),
        findings: [], questions: [], limitations: ['Synthetic frozen source analysis; no Commerce runtime or tests executed.'] };
      if (input.task.id === 'implement') result.changes = [{ path: source,
        beforeHash: input.context.files.find((file) => file.path === source).hash, content: after }];
      return { result: { kind: 'result', inputRevision: input.inputRevision, call: null, result },
        usage: { input_tokens: 3, output_tokens: 1 } };
    } });
}

test('friendly requests select bounded Commerce routes without granting test or live access', () => {
  for (const action of ['discovery', 'review', 'fix', 'feature']) {
    for (const platform of ['codex', 'copilot', 'claude']) {
      const changing = ['fix', 'feature'].includes(action);
      const request = friendlyRequest(action, { platform, paths: [source],
        writePaths: changing ? [source] : [], description: changing ? 'Prevent duplicate orders.' : '' });
      assert.equal(request.domain, 'adobe-commerce');
      assert.equal(request.platform, platform);
      assert.equal(request.workflow, action === 'discovery' ? 'planning' : action);
      assert.equal(request.authorization.applicationChanges, changing);
      assert.equal(request.authorization.testExecution, false);
      assert.equal(request.checks, undefined);
      assert.match(request.request, /Do not retrieve credentials, contact integration endpoints, execute project commands/);
      if (changing) assert.deepEqual(request.scope.writePaths, [source]);
      else assert.equal(request.scope.writePaths, undefined);
    }
  }
  assert.throws(() => friendlyRequest('fix', { platform: 'codex', paths: [source], description: 'Fix it' }), /replacement targets/);
  assert.throws(() => friendlyRequest('feature', { platform: 'codex', paths: [source], writePaths: ['other.txt'], description: 'Build it' }), /within the selected source/);
  assert.throws(() => friendlyRequest('fix', { platform: 'codex', paths: ['AGENTS.md'], writePaths: ['AGENTS.md'], description: 'Edit instructions' }), /instruction files/);
});

test('setup saves exact source files and new folder files require an explicit selection', async (t) => {
  const f = fixture(t);
  const configured = await setup(f, ['--platform', 'claude', '--json']);
  assert.deepEqual(JSON.parse(configured.stdout), { version: 1, root: f.root, platform: 'claude', paths: [source] });
  assert.match(configured.stderr, /stores no credentials/);
  assert.match(configured.stderr, /Applicable repository guidance also supplied:[\s\S]*AGENTS\.md/);
  assert.deepEqual(loadProject(f.root).paths, [source]);
  assert.deepEqual(runNames(f.root), []);
  const additional = 'app/code/Example/Module/new.txt';
  writeFileSync(path.join(f.root, additional), 'New source needs approval.\n');
  const remembered = await f.call(['adobe', 'discovery', '--preview', '--json']);
  assert.deepEqual(JSON.parse(remembered.stdout).config.scope.paths, [source]);
  const selected = await f.call(['adobe', 'discovery', '--preview', '--json', '--file', path.dirname(source)]);
  assert.deepEqual(JSON.parse(selected.stdout).config.scope.paths, [additional, source].sort());
  assert.deepEqual(loadProject(f.root).paths, [source], 'one-run overrides do not broaden the saved scope');
  assert.deepEqual(runNames(f.root), []);
});

test('preview all platforms needs no model, authentication, confirmation, or saved run', async (t) => {
  const f = fixture(t);
  await setup(f);
  for (const platform of ['codex', 'copilot', 'claude']) {
    const preview = await f.call(['adobe', 'discovery', '--preview', '--platform', platform, '--json'], {
      execute: () => assert.fail('Preview must not execute a worker'),
      prompt: () => assert.fail('Preview must not ask for confirmation'),
    });
    const plan = JSON.parse(preview.stdout);
    assert.equal(plan.platform, platform);
    assert.equal(plan.config.workflow, 'planning');
    assert.ok(plan.tasks.find((task) => task.id === 'profile').outputs.includes('integration-register'));
    assert.match(preview.stderr, /project commands\/tests off; live integration access off/);
    assert.match(preview.stderr, /Applicable repository guidance also supplied:[\s\S]*AGENTS\.md/);
    assert.equal(preview.stderr.includes('Saved:'), false);
  }
  assert.equal(loadProject(f.root).platform, 'codex');
  assert.equal(latestRun(f.root), null);
  assert.deepEqual(runNames(f.root), []);
});

test('remembered files becoming folders cannot silently broaden approved source', async (t) => {
  const f = fixture(t);
  await setup(f);
  renameSync(path.join(f.root, source), path.join(f.root, 'old-source.txt'));
  mkdirSync(path.join(f.root, source));
  writeFileSync(path.join(f.root, source, 'unapproved.txt'), 'This child was not selected at setup.\n');
  await assert.rejects(f.call(['adobe', 'discovery', '--preview', '--json']), /file|folder|regular/i);
  assert.deepEqual(loadProject(f.root).paths, [source]);
  assert.deepEqual(runNames(f.root), []);
});

test('noninteractive calls require confirmation and mutations require explicit write targets before saving', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.call(['setup', '--repo', f.root, '--file', source]), /interactive terminal/);
  assert.equal(existsSync(path.join(stateDirectory(f.root), 'project.json')), false);
  await setup(f);
  await assert.rejects(f.call(['adobe', 'discovery']), /interactive terminal/);
  await assert.rejects(f.call(['adobe', 'fix', 'Prevent duplicates', '--yes']), /explicit --write/);
  await assert.rejects(f.call(['adobe', 'feature', 'Add a field', '--preview', '--yes']), /explicit --write/);
  await assert.rejects(f.call(['adobe', 'review'], { prompt: async () => 'no' }), /Cancelled/);
  assert.deepEqual(runNames(f.root), []);
  assert.equal(latestRun(f.root), null);
});

test('bad arguments, protected scope, and invalid replacement paths fail without saving', async (t) => {
  const f = fixture(t);
  await setup(f);
  writeFileSync(path.join(f.root, '.env'), 'SYNTHETIC_SECRET=not-a-real-secret\n');
  for (const args of [
    ['adobe', 'discovery', '--unknown'],
    ['adobe', 'discovery', '--yes', '--platform', 'other'],
    ['adobe', 'discovery', '--yes', '--timeout-seconds', '601'],
    ['adobe', 'discovery', '--yes', '--file', '.env'],
    ['adobe', 'discovery', '--yes', '--file', '../outside.txt'],
    ['adobe', 'review', '--yes', '--write', source],
    ['adobe', 'fix', 'Prevent duplicates', '--yes', '--write', 'dirty.txt'],
    ['adobe', 'fix', 'Prevent duplicates', '--yes', '--write', source, '--write', source],
    ['status', '--preview'],
  ]) await assert.rejects(f.call(args));
  assert.deepEqual(runNames(f.root), []);
  assert.equal(latestRun(f.root), null);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
});

test('interactive setup and source replacement choices remain explicit', async (t) => {
  const f = fixture(t);
  const answers = [f.root, '1', source, '', 'yes'];
  const questions = [];
  await f.call(['setup'], { prompt: async (question) => { questions.push(question); return answers.shift(); } });
  assert.equal(answers.length, 0);
  assert.match(questions.join('\n'), /Save this project setup/);
  const mutationAnswers = ['1'];
  const preview = await f.call(['adobe', 'fix', 'Prevent duplicates', '--preview', '--json'], {
    prompt: async () => mutationAnswers.shift(),
  });
  assert.deepEqual(JSON.parse(preview.stdout).config.scope.writePaths, [source]);
  assert.equal(mutationAnswers.length, 0);
  assert.deepEqual(runNames(f.root), []);
});

test('discovery executes shared skill and broker turns with JSON stdout and token progress on stderr', async (t) => {
  const f = fixture(t), seen = [];
  await setup(f);
  const execution = await f.call(['adobe', 'discovery', '--yes', '--json'], { execute: syntheticExecutor(seen) });
  const saved = JSON.parse(execution.stdout);
  assert.equal(saved.executionStatus, 'completed');
  assert.equal(saved.qualityOutcome, 'limited');
  assert.equal(saved.savedRun, latestRun(f.root));
  assert.deepEqual(saved.usage, { reportedTasks: seen.length, inputTokens: seen.length * 3, outputTokens: seen.length });
  assert.match(execution.stderr, /Running: profile .*commerce-project-discovery, commerce-integration-discovery/);
  assert.match(execution.stderr, /Tokens: profile turn 1 \| 3 input \+ 1 output = 4 total/);
  assert.match(execution.stderr, /Run tokens \(completed\)/);
  assert.equal(execution.stdout.includes('Running:'), false);
  const profileTurns = seen.filter((input) => input.task.id === 'profile');
  assert.equal(profileTurns.length, 2);
  assert.equal(profileTurns[1].toolHistory[0].call.name, 'source.read');
  assert.equal(profileTurns[1].toolHistory[0].output.output.content, before.trimEnd());
  assert.ok(seen.every((input) => !input.tools.some(({ name }) => name === 'check.run' || name === 'patch.validate')));
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
  const report = await f.call(['report', '--json']);
  assert.ok(JSON.parse(report.stdout).results.some((result) => result.artifacts.some((artifact) => artifact.type === 'integration-register')));
  const status = await f.call(['status', '--json']);
  assert.equal(JSON.parse(status.stdout).results, undefined);
});

test('reports retain dated saved evidence after the checkout changes without rereading selected source', async (t) => {
  const f = fixture(t);
  await setup(f);
  const run = await f.call(['adobe', 'discovery', '--yes', '--json'], { execute: syntheticExecutor() });
  const old = JSON.parse(run.stdout);
  writeFileSync(path.join(f.root, source), 'New local source after discovery.\n');
  const status = await f.call(['status', '--run', old.runId, '--json']);
  assert.equal(JSON.parse(status.stdout).snapshotCurrent, false);
  renameSync(path.join(f.root, source), path.join(f.root, 'renamed-source.txt'));
  const report = await f.call(['report']);
  assert.match(report.stdout, /Historical evidence: the checkout has changed/);
  assert.match(report.stdout, /Synthetic bounded artifact/);
  assert.match(report.stdout, /No integrations observed in the supplied scope/);
  assert.equal(report.stdout.includes('New local source after discovery'), false);
  assert.equal(runNames(f.root).length, 1);
});

test('historical reports still reject altered saved stage evidence', async (t) => {
  const f = fixture(t);
  await setup(f);
  const run = await f.call(['adobe', 'discovery', '--yes', '--json'], { execute: syntheticExecutor() });
  writeFileSync(path.join(f.root, source), 'Later checkout change.\n');
  const resultFile = path.join(run.savedRun, 'execution', 'profile.result.json');
  const result = JSON.parse(readFileSync(resultFile, 'utf8'));
  result.artifacts.find((artifact) => artifact.type !== 'integration-register').content = 'Tampered saved conclusion.';
  writeFileSync(resultFile, JSON.stringify(result));
  await assert.rejects(f.call(['report']), /evidence changed|result.*changed|revision changed/i);
});

test('feature and fix shortcuts preserve explicit guarded application, index, and unrelated changes', async (t) => {
  for (const action of ['fix', 'feature']) {
    const f = fixture(t), seen = [];
    await setup(f);
    const originalIndex = index(f.root);
    const run = await f.call(['adobe', action, 'Prevent duplicate orders', '--write', source, '--yes', '--json'], {
      execute: syntheticExecutor(seen),
    });
    assert.equal(JSON.parse(run.stdout).executionStatus, 'completed');
    assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
    assert.deepEqual(index(f.root), originalIndex);
    const implementing = seen.find((input) => input.task.id === 'implement');
    assert.ok(implementing.tools.some(({ name }) => name === 'patch.validate'));
    assert.ok(seen.every((input) => !input.tools.some(({ name }) => name === 'check.run')));
    const checked = await f.call(['apply', '--check', '--json']);
    assert.equal(JSON.parse(checked.stdout).applicationStatus, 'ready');
    assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
    await assert.rejects(f.call(['apply']), /interactive terminal/);
    assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
    const applied = await f.call(['apply', '--yes', '--json']);
    assert.equal(JSON.parse(applied.stdout).applicationStatus, 'applied');
    assert.equal(readFileSync(path.join(f.root, source), 'utf8'), after);
    assert.equal(readFileSync(path.join(f.root, 'dirty.txt'), 'utf8'), 'existing unstaged work\n');
    assert.deepEqual(index(f.root), originalIndex);
  }
});

test('saved run selection rejects traversal and other checkout evidence', async (t) => {
  const f = fixture(t), other = fixture(t);
  await setup(f);
  const run = await f.call(['adobe', 'discovery', '--yes', '--json'], { execute: syntheticExecutor() });
  const id = JSON.parse(run.stdout).runId;
  await assert.rejects(f.call(['report', '--run', `../${id}`]), /run ID|run identifier/);
  mkdirSync(stateDirectory(other.root), { recursive: true });
  cpSync(run.savedRun, path.join(stateDirectory(other.root), id), { recursive: true });
  await assert.rejects(other.call(['report', '--run', id]), /different checkout|does not belong/);
  const alias = '00000000-0000-0000-0000-000000000001';
  symlinkSync(run.savedRun, path.join(stateDirectory(other.root), alias));
  await assert.rejects(other.call(['status', '--run', alias]), /saved records|Symlink/);
  assert.equal(runNames(f.root).length, 1);
});

test('both command entry points expose help and the wrapper preserves JSON preview', async (t) => {
  const f = fixture(t);
  await setup(f);
  for (const [command, args] of [[process.execPath, [cli, '--help']], ['sh', [wrapper, '--help']]]) {
    const result = spawnSync(command, args, { cwd: f.root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /commerce adobe discovery/);
    assert.equal(result.stderr, '');
  }
  const preview = spawnSync('sh', [wrapper, 'adobe', 'discovery', '--preview', '--json'], { cwd: f.root, encoding: 'utf8' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).domain, 'adobe-commerce');
  assert.equal(JSON.parse(preview.stdout).platform, 'codex');
  assert.deepEqual(runNames(f.root), []);
});
