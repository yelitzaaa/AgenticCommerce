import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createDemoProject } from '../src/demo-project.mjs';
import { runCommerce } from '../src/friendly-cli.mjs';
import { latestRun, loadProject } from '../src/project-profile.mjs';
import { stateDirectory } from '../src/snapshot.mjs';

const sink = () => ({ content: '', write(value) { this.content += value; } });
const printedRoot = (output) => {
  const quoted = output.content.match(/Demo checkout: ("(?:[^"\\]|\\.)*")/);
  assert.ok(quoted, 'The generated checkout must be visible');
  return JSON.parse(quoted[1]);
};
const runNames = (root) => readdirSync(stateDirectory(root)).filter((name) => /^[a-f0-9-]{36}$/.test(name));

function demoOutput(t) {
  const output = sink();
  t.after(() => {
    const quoted = output.content.match(/Demo checkout: ("(?:[^"\\]|\\.)*")/);
    if (quoted) rmSync(JSON.parse(quoted[1]), { recursive: true, force: true });
  });
  return output;
}

function answers(values) {
  const remaining = [...values], questions = [];
  return { remaining, questions, prompt: async (question) => {
    questions.push(question);
    assert.ok(remaining.length, `Unexpected prompt: ${question}`);
    return remaining.shift();
  } };
}

test('demo command prepares a fictional preview for every platform without running or prompting', async (t) => {
  for (const platform of ['codex', 'copilot', 'claude']) {
    const output = sink(), error = sink();
    const result = await runCommerce(['demo', '--platform', platform, '--json'], {
      input: { isTTY: false }, output, error,
      execute: () => assert.fail('Demo must not dispatch agents'),
      prompt: () => assert.fail('Fictional demo preparation must not ask to use a real checkout'),
    });
    t.after(() => rmSync(result.project.root, { recursive: true, force: true }));
    const rendered = JSON.parse(output.content);
    assert.equal(rendered.mode, 'demo-preview');
    assert.equal(rendered.synthetic, true);
    assert.equal(rendered.modelCalls, 0);
    assert.equal(rendered.platform, platform);
    assert.equal(rendered.plan.tasks.length, 5);
    assert.equal(rendered.plan.domain, 'adobe-commerce');
    assert.equal(rendered.plan.config.authorization.applicationChanges, false);
    assert.equal(rendered.plan.config.authorization.testExecution, false);
    assert.ok(rendered.plan.tasks[0].outputs.includes('integration-register'));
    assert.deepEqual(loadProject(result.project.root).paths, rendered.plan.config.scope.paths);
    assert.equal(latestRun(result.project.root), null);
    assert.equal(readdirSync(stateDirectory(result.project.root)).some((name) => /^[a-f0-9-]{36}$/.test(name)), false);
    assert.match(error.content, /No agents, model calls/);
    assert.match(error.content, /no Adobe Commerce runtime is installed/);
  }
});

test('demo entry point prints usable shell commands and creates no fabricated reports', (t) => {
  const cli = new URL('../bin/commerce.mjs', import.meta.url).pathname;
  const result = spawnSync(process.execPath, [cli, 'demo'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  const quoted = result.stdout.match(/^Demo checkout: (.+)$/m);
  assert.ok(quoted);
  const root = JSON.parse(quoted[1]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(result.stdout, /Rehearse without model calls/);
  assert.ok(result.stdout.includes(`commerce adobe discovery --repo '${root}' --preview`));
  assert.match(result.stdout, /normal platform usage applies/);
  assert.ok(result.stdout.includes(`commerce adobe discovery --repo '${root}'\n`));
  assert.ok(result.stdout.includes(`commerce status --repo '${root}'`));
  assert.ok(result.stdout.includes(`commerce report --repo '${root}'`));
  assert.equal(existsSync(path.join(stateDirectory(root), 'latest.json')), false);
  assert.equal(existsSync(path.join(root, 'execution')), false);
  assert.match(readFileSync(path.join(root, 'docs/integrations.md'), 'utf8'), /fictional/i);
});

test('interactive demo previews the generated checkout without changing cwd or the launching project', async (t) => {
  const parent = createDemoProject({ platform: 'claude' });
  t.after(() => rmSync(parent.root, { recursive: true, force: true }));
  const originalCwd = process.cwd(), profile = structuredClone(loadProject(parent.root));
  const output = demoOutput(t), error = sink(), dialogue = answers(['2']);
  const result = await runCommerce(['demo', '--platform', 'copilot', '--no-animate'], {
    cwd: parent.root, input: { isTTY: false }, output, error, prompt: dialogue.prompt,
    execute: () => assert.fail('A preview must not dispatch agents'),
  });
  const root = printedRoot(output);
  assert.equal(dialogue.remaining.length, 0);
  assert.equal(dialogue.questions.length, 1, 'Preview does not ask discovery or permission questions');
  assert.equal(result.project.root, root);
  assert.notEqual(root, parent.root);
  assert.equal(result.plan.snapshot.root, root);
  assert.equal(result.plan.platform, 'copilot');
  assert.deepEqual(result.plan.config.scope.paths, loadProject(root).paths);
  assert.match(output.content, /Preview only/);
  assert.equal(latestRun(root), null);
  assert.deepEqual(runNames(root), []);
  assert.deepEqual(loadProject(parent.root), profile);
  assert.equal(latestRun(parent.root), null);
  assert.equal(process.cwd(), originalCwd);
});

test('interactive demo defaults to guided discovery and cancellation saves no run', async (t) => {
  const output = demoOutput(t), error = sink();
  const dialogue = answers(['', 'Discover order export readiness', 'Ledger ERP', 'Who owns the mappings?', 'no']);
  const originalCwd = process.cwd();
  await assert.rejects(runCommerce(['demo', '--no-animate'], {
    input: { isTTY: false }, output, error, prompt: dialogue.prompt,
    execute: () => assert.fail('Cancelled guided discovery must not execute'),
  }), /Cancelled/);
  const root = printedRoot(output);
  assert.equal(dialogue.remaining.length, 0);
  assert.equal(dialogue.questions.length, 5);
  assert.match(dialogue.questions[1], /discovery focus/i);
  assert.match(dialogue.questions[2], /integrations/i);
  assert.match(dialogue.questions[3], /known gaps/i);
  assert.match(dialogue.questions[4], /Start these agents/i);
  assert.match(output.content, new RegExp(`Checkout: "${root}"`));
  assert.equal(loadProject(root).platform, 'codex');
  assert.equal(latestRun(root), null);
  assert.deepEqual(runNames(root), []);
  assert.equal(process.cwd(), originalCwd);
});

test('interactive demo can finish after preparation without discovery questions', async (t) => {
  const output = demoOutput(t), error = sink(), dialogue = answers(['3']);
  const result = await runCommerce(['demo', '--no-animate'], {
    input: { isTTY: false }, output, error, prompt: dialogue.prompt,
    execute: () => assert.fail('Finishing the demo must not execute'),
  });
  assert.equal(dialogue.remaining.length, 0);
  assert.equal(dialogue.questions.length, 1);
  assert.equal(result.project.root, printedRoot(output));
  assert.equal(latestRun(result.project.root), null);
  assert.deepEqual(runNames(result.project.root), []);
});

test('demo --preview goes directly to a generated-project preview without prompts or inference', async (t) => {
  const output = demoOutput(t), error = sink();
  const result = await runCommerce(['demo', '--preview', '--no-animate'], {
    input: { isTTY: false }, output, error,
    prompt: () => assert.fail('An explicit preview must not prompt'),
    execute: () => assert.fail('An explicit preview must not execute'),
  });
  assert.equal(result.project.root, printedRoot(output));
  assert.equal(result.plan.snapshot.root, result.project.root);
  assert.match(output.content, /Preview only/);
  assert.equal(latestRun(result.project.root), null);
  assert.deepEqual(runNames(result.project.root), []);
});

test('demo refuses existing-checkout and execution flags', async () => {
  for (const args of [['--repo', '/existing/checkout'], ['--yes'], ['--write', 'src/stock-status.mjs'], ['--model', 'any-model']]) {
    await assert.rejects(runCommerce(['demo', ...args], { output: sink(), error: sink() }), /option does not apply/);
  }
  await assert.rejects(runCommerce(['demo', '--platform', 'unknown'], { output: sink(), error: sink() }), /Choose codex/);
});
