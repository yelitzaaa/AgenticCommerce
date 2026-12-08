import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runCommerce } from '../src/friendly-cli.mjs';
import { latestRun, loadProject } from '../src/project-profile.mjs';
import { stateDirectory } from '../src/snapshot.mjs';

const sink = () => ({ content: '', write(value) { this.content += value; } });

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
  assert.match(result.stdout, /commerce adobe discovery --preview/);
  assert.match(result.stdout, /normal platform usage applies/);
  assert.match(result.stdout, /commerce report/);
  assert.equal(existsSync(path.join(stateDirectory(root), 'latest.json')), false);
  assert.equal(existsSync(path.join(root, 'execution')), false);
  assert.match(readFileSync(path.join(root, 'docs/integrations.md'), 'utf8'), /fictional/i);
});

test('demo refuses existing-checkout and execution flags', async () => {
  for (const args of [['--repo', '/existing/checkout'], ['--yes'], ['--write', 'src/stock-status.mjs'], ['--model', 'any-model']]) {
    await assert.rejects(runCommerce(['demo', ...args], { output: sink(), error: sink() }), /option does not apply/);
  }
  await assert.rejects(runCommerce(['demo', '--platform', 'unknown'], { output: sink(), error: sink() }), /Choose codex/);
});
