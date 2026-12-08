import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePlan } from '../src/executor.mjs';
import { runCommerce } from '../src/friendly-cli.mjs';
import { latestRun, loadProject } from '../src/project-profile.mjs';
import { stateDirectory } from '../src/snapshot.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const source = 'app/code/Example/Orders/notes.txt';
const before = 'Order export sends one order.\n';
const artifactText = 'Synthetic discovery: inspect the order export mapping with its owner.';
const sink = () => ({ content: '', write(value) { this.content += value; return true; } });
const runNames = (root) => existsSync(stateDirectory(root))
  ? readdirSync(stateDirectory(root)).filter((name) => /^[a-f0-9-]{36}$/.test(name)) : [];

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'commerce-interactive-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
  writeFileSync(path.join(root, source), before);
  writeFileSync(path.join(root, 'AGENTS.md'), 'Preserve unrelated work.\n');
  execFileSync('git', ['-C', root, 'add', '--', source, 'AGENTS.md']);
  return { root, async call(args, options = {}) {
    const output = sink(), error = sink();
    const result = await runCommerce(args, { cwd: root, input: { isTTY: false }, output, error, ...options });
    return { ...result, stdout: output.content, stderr: error.content };
  } };
}

function answers(values) {
  const remaining = [...values], questions = [];
  return { questions, remaining, prompt: async (question) => {
    questions.push(question);
    assert.ok(remaining.length, `Unexpected prompt: ${question}`);
    return remaining.shift();
  } };
}

function syntheticExecutor(seen, content = artifactText) {
  return (plan, directory, options) => {
    seen.push(structuredClone(plan));
    return executePlan(plan, directory, { ...options,
      preflight: async () => ({ version: 'synthetic', tools: [], mode: 'context-only' }),
      worker: async (input) => {
        const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
          outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
            content: type === 'integration-register' ? emptyIntegrationContent(input) : content })),
          findings: [], questions: [], limitations: ['Synthetic scoped source analysis; no runtime or project checks executed.'] };
        if (input.task.id === 'implement') result.changes = [{ path: source,
          beforeHash: input.context.files.find((file) => file.path === source).hash,
          content: 'Order export sends each order exactly once.\n' }];
        return { result: { kind: 'result', inputRevision: input.inputRevision, call: null, result },
          usage: { input_tokens: 4, output_tokens: 2 } };
      } });
  };
}

async function setup(f) {
  return f.call(['setup', '--repo', f.root, '--file', source, '--yes']);
}

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(file) : entry.isFile() && entry.name.endsWith('.md') ? [file] : [];
  });
}

test('interactive discovery binds the supplied focus, integrations and gaps without broadening authorization', async (t) => {
  const f = fixture(t), seen = [];
  await setup(f);
  const profile = structuredClone(loadProject(f.root));
  const dialogue = answers(['Assess order export readiness', 'Example ERP and warehouse', 'Shipment acknowledgments have no documented owner', 'yes']);
  const run = await f.call(['adobe', 'discovery'], { prompt: dialogue.prompt, execute: syntheticExecutor(seen) });
  assert.equal(dialogue.remaining.length, 0);
  assert.equal(seen.length, 1);
  const config = seen[0].config;
  assert.match(config.request, /USER.REPORTED/i);
  for (const detail of ['Assess order export readiness', 'Example ERP and warehouse', 'Shipment acknowledgments have no documented owner']) {
    assert.ok(config.request.includes(detail), `Missing user-reported context: ${detail}`);
  }
  assert.deepEqual(config.scope.paths, [source]);
  assert.deepEqual(config.authorization, { applicationChanges: false, testExecution: false });
  assert.equal(config.checks, undefined);
  assert.equal(config.scope.environment, 'local');
  assert.deepEqual(loadProject(f.root), profile);
  assert.deepEqual(Object.keys(loadProject(f.root)).sort(), ['paths', 'platform', 'root', 'version']);
  assert.match(run.stdout, /Synthetic discovery: inspect the order export mapping/);
  assert.match(run.stderr, /Run tokens \(completed\)/);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
});

test('discovery can configure a checkout inline when launched outside Git', async (t) => {
  const f = fixture(t), seen = [];
  const outside = mkdtempSync(path.join(os.tmpdir(), 'commerce-launcher-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const dialogue = answers([f.root, '1', source, '', 'yes', 'Map integration ownership', 'Example ERP', '', 'yes']);
  const run = await f.call(['adobe', 'discovery'], { cwd: outside, prompt: dialogue.prompt, execute: syntheticExecutor(seen) });
  assert.equal(dialogue.remaining.length, 0);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].snapshot.root, f.root);
  assert.deepEqual(seen[0].config.scope.paths, [source]);
  assert.equal(seen[0].platform, 'codex');
  assert.ok(seen[0].config.request.includes('Map integration ownership'));
  assert.deepEqual(loadProject(f.root), { version: 1, root: f.root, platform: 'codex', paths: [source] });
  assert.equal(run.savedRun, latestRun(f.root));
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
});

test('cancelling discovery after its questions starts no engine and saves no run', async (t) => {
  const f = fixture(t);
  await setup(f);
  const dialogue = answers(['Find unknown integration owners', '', '', 'no']);
  await assert.rejects(f.call(['adobe', 'discovery'], { prompt: dialogue.prompt,
    execute: () => assert.fail('Cancelled discovery must not execute') }), /Cancelled/);
  assert.equal(dialogue.remaining.length, 0);
  assert.deepEqual(runNames(f.root), []);
  assert.equal(latestRun(f.root), null);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
});

test('a positional discovery focus skips only its focus prompt and a missing fix description is asked interactively', async (t) => {
  const f = fixture(t), seen = [];
  await setup(f);
  const discovery = answers(['Example ERP', 'Order export mapping is undocumented', 'yes']);
  await f.call(['adobe', 'discovery', 'Investigate order export'], { prompt: discovery.prompt, execute: syntheticExecutor(seen) });
  assert.equal(discovery.remaining.length, 0);
  assert.ok(seen[0].config.request.includes('Investigate order export'));
  assert.ok(seen[0].config.request.includes('Order export mapping is undocumented'));
  const fix = answers(['Prevent duplicate order exports', '1', 'yes']);
  await f.call(['adobe', 'fix'], { prompt: fix.prompt, execute: syntheticExecutor(seen) });
  assert.equal(fix.remaining.length, 0);
  assert.equal(seen[1].config.workflow, 'fix');
  assert.ok(seen[1].config.request.includes('Prevent duplicate order exports'));
  assert.deepEqual(seen[1].config.scope.writePaths, [source]);
  assert.deepEqual(seen[1].config.authorization, { applicationChanges: true, testExecution: false });
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before, 'implementation stays an unapplied proposal');
  assert.deepEqual(loadProject(f.root).paths, [source]);
});

test('preview and JSON commands skip the new dialogue and preserve machine-readable stdout', async (t) => {
  const f = fixture(t), seen = [];
  await setup(f);
  const profile = structuredClone(loadProject(f.root));
  const alternate = 'additional-integration-notes.txt';
  writeFileSync(path.join(f.root, alternate), 'Sanitized warehouse integration notes.\n');
  const noPrompt = () => assert.fail('Explicit preview/JSON must not ask discovery questions');
  const preview = await f.call(['adobe', 'discovery', '--preview', '--json', '--platform', 'claude', '--file', alternate], { prompt: noPrompt,
    execute: () => assert.fail('Preview must not execute') });
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.config.workflow, 'planning');
  assert.equal(plan.platform, 'claude');
  assert.deepEqual(plan.config.scope.paths, [alternate]);
  assert.deepEqual(loadProject(f.root), profile, 'one-run scope and platform do not rewrite setup');
  assert.deepEqual(runNames(f.root), []);
  const run = await f.call(['adobe', 'discovery', '--yes', '--json'], { prompt: noPrompt, execute: syntheticExecutor(seen) });
  const result = JSON.parse(run.stdout);
  assert.equal(result.executionStatus, 'completed');
  assert.equal(result.savedRun, latestRun(f.root));
  assert.equal(run.stdout.includes('Synthetic discovery:'), false);
  assert.match(run.stderr, /Tokens:/);
  await assert.rejects(f.call(['adobe', 'discovery', '--yes', '--json', '--output', 'file']), /json|output/i);
});

test('long output is saved privately as Markdown and forced terminal/file modes are honored', async (t) => {
  const f = fixture(t);
  await setup(f);
  const longArtifact = `${artifactText}\n${'Detailed synthetic inventory evidence.\n'.repeat(700)}`;
  const run = await f.call(['adobe', 'discovery', '--yes'], { execute: syntheticExecutor([], longArtifact) });
  const reports = markdownFiles(run.savedRun);
  assert.equal(reports.length, 1);
  const report = readFileSync(reports[0], 'utf8');
  assert.ok(report.includes(longArtifact));
  assert.equal(statSync(reports[0]).mode & 0o777, 0o600);
  assert.ok(run.stdout.includes(reports[0]));
  assert.equal(run.stdout.includes(longArtifact), false);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), before);
  const terminal = await f.call(['report', '--output', 'terminal']);
  assert.ok(terminal.stdout.includes(longArtifact));
  const short = await f.call(['adobe', 'discovery', '--yes', '--output', 'file'], { execute: syntheticExecutor([]) });
  const shortFiles = markdownFiles(short.savedRun);
  assert.equal(shortFiles.length, 1);
  assert.match(readFileSync(shortFiles[0], 'utf8'), /Synthetic discovery: inspect the order export mapping/);
  assert.ok(short.stdout.includes(shortFiles[0]));
  assert.equal(short.stdout.includes(artifactText), false);
  await assert.rejects(f.call(['report', '--output', 'other']), /output|terminal|file/i);
});

test('an unconfigured preview never writes an inline project profile', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.call(['adobe', 'discovery', '--preview'], {
    prompt: () => assert.fail('Preview cannot start persisted setup'),
    execute: () => assert.fail('Preview cannot execute'),
  }), /setup|configured/i);
  assert.equal(existsSync(path.join(stateDirectory(f.root), 'project.json')), false);
  assert.deepEqual(runNames(f.root), []);
});

test('invalid workflow options fail before prompting or saving inline setup', async (t) => {
  const f = fixture(t);
  for (const options of [['--timeout-seconds', '601'], ['--timeout-seconds', 'bad'], ['--write', source]]) {
    await assert.rejects(f.call(['adobe', 'discovery', ...options], {
      prompt: () => assert.fail('Invalid options must fail before setup'),
      execute: () => assert.fail('Invalid options cannot execute'),
    }), /deadline|write applies/);
    assert.equal(existsSync(path.join(stateDirectory(f.root), 'project.json')), false);
    assert.deepEqual(runNames(f.root), []);
  }
});
