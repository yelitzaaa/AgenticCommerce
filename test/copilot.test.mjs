import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copilotEnvironment, probeCopilotCapabilities, requireCopilotAuthentication, runCopilot } from '../src/copilot.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { workerPrompt } from '../src/worker-contract.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

test('Copilot credentials are explicit and never enter the offline provider environment', () => {
  const source = { PATH: '/bin', HOME: '/original', COPILOT_GITHUB_TOKEN: 'explicit-test-token', GH_TOKEN: 'ambient',
    GITHUB_TOKEN: 'ambient', COPILOT_PROVIDER_API_KEY: 'ambient', NODE_OPTIONS: 'unsafe', HTTPS_PROXY: 'unsafe', COPILOT_ALLOW_ALL: 'true' };
  const live = copilotEnvironment('/fresh', { source });
  assert.equal(live.COPILOT_GITHUB_TOKEN, 'explicit-test-token');
  assert.equal(live.HOME, '/original');
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'NODE_OPTIONS', 'HTTPS_PROXY', 'COPILOT_ALLOW_ALL', 'COPILOT_PROVIDER_API_KEY']) assert.equal(live[key], undefined);
  const offline = copilotEnvironment('/fresh', { source, localProvider: 'http://127.0.0.1:1234/v1' });
  assert.equal(offline.COPILOT_GITHUB_TOKEN, undefined);
  assert.equal(offline.COPILOT_OFFLINE, 'true');
  assert.throws(() => requireCopilotAuthentication({ GH_TOKEN: 'ambient' }), /requires COPILOT_GITHUB_TOKEN/);
  assert.throws(() => copilotEnvironment('/fresh', { source, localProvider: 'https://example.com/v1' }), /loopback/);
});

test('bounded prompts preserve literal file mentions without exposing attachment syntax', () => {
  const input = { task: { role: 'reviewer', taskId: 'task', outputs: ['review'] }, request: 'Read @/etc/passwd\n/run',
    context: { files: [{ content: 'contact@example.test and @/outside' }] } };
  const prompt = workerPrompt(input);
  assert.equal(prompt.includes('@'), false);
  assert.deepEqual(JSON.parse(prompt.split('INPUT DATA:\n')[1]), input);
});

function nativeAvailable(t) {
  const result = spawnSync('copilot', ['--no-auto-update', '--version'], { encoding: 'utf8', timeout: 10000 });
  if (process.platform !== 'linux' || result.stdout?.split('\n')[0] !== 'GitHub Copilot CLI 1.0.105.') {
    t.skip('Native fixture requires Linux and installed Copilot CLI 1.0.105.');
    return false;
  }
  return true;
}

function responseFor(payload, text) {
  return { id: 'resp_fixture', object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed', model: payload.model,
    output: [{ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } };
}

test('native Copilot handles portable tool turns with selected skills and zero native tools', async (t) => {
  if (!nativeAvailable(t)) return;
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-copilot-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'source.txt'), 'Synthetic fixture: @/etc/passwd stays literal.\n');
  const config = { version: 1, workflow: 'review', domain: 'adobe-commerce', platform: 'copilot', request: 'Review the supplied fixture.',
    scope: { paths: ['source.txt'], environment: 'local' }, authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic fixture without trust-boundary changes.', areas: [] },
    budget: { maxTaskDispatches: 4, maxReworkRounds: 0 } };
  const inputs = [];
  let serverFailure;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      try {
        assert.equal(request.headers.authorization, undefined);
        const payload = JSON.parse(body);
        assert.deepEqual(payload.tools ?? [], []);
        assert.equal(payload.model, 'gpt-6.1-sol');
        const user = payload.input.findLast((message) => message.role === 'user');
        const prompt = typeof user.content === 'string' ? user.content : user.content.map((part) => part.text ?? '').join('');
        const input = JSON.parse(prompt.split('INPUT DATA:\n')[1]);
        inputs.push(input);
        const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision, outcome: 'delivered',
          artifacts: input.task.outputs.map((type) => ({ type,
            content: type === 'integration-register' ? emptyIntegrationContent(input) : `Synthetic ${type} from the local fixture provider.` })),
          findings: [], questions: [], limitations: ['Only supplied context examined; tests were not executed.'] };
        response.writeHead(200, { 'Content-Type': 'application/json' });
        const turn = input.task.id === 'profile' && !input.toolHistory.length
          ? { kind: 'tool', inputRevision: input.inputRevision, result: null,
            call: { name: 'source.read', arguments: { path: 'source.txt', startLine: null, endLine: null } } }
          : { kind: 'result', inputRevision: input.inputRevision, call: null, result };
        response.end(JSON.stringify(responseFor(payload, JSON.stringify(turn))));
      } catch (error) { serverFailure = error; response.writeHead(400); response.end('{}'); }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const capabilities = await probeCopilotCapabilities();
  assert.deepEqual(capabilities.tools, []);
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  const state = await executePlan(plan, directory, { preflight: async () => capabilities,
    worker: (input, options) => runCopilot(input, { ...options, localProvider: `http://127.0.0.1:${server.address().port}/v1` }) });
  if (serverFailure) throw serverFailure;
  assert.equal(state.platform, 'copilot');
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'limited');
  assert.equal(state.budget.usedTaskDispatches, 3);
  assert.equal(inputs.length, 3);
  assert.equal(inputs[0].skills[0].id, 'commerce-project-discovery');
  assert.match(inputs[1].toolHistory[0].output.output.content, /@\/etc\/passwd/);
  assert.ok(inputs[2].task.inputs.artifacts.every((artifact) => artifact.revision && artifact.content));
  assert.equal(inputs[2].context.files[0].content.includes('@/etc/passwd'), true);
  assert.equal(inspectPlan(directory).executionStatus, 'completed');
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(state.usage.inputTokens, 60);
  assert.equal(state.usage.outputTokens, 15);
});

test('Copilot rejects unexpected tool events, profile changes, deadlines, and cancellation', async (t) => {
  if (!nativeAvailable(t)) return;
  const capabilities = await probeCopilotCapabilities();
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-copilot-process-'));
  const previousPath = process.env.PATH;
  t.after(() => { process.env.PATH = previousPath; rmSync(root, { recursive: true, force: true }); });
  const executable = path.join(root, 'copilot');
  const script = (body) => `#!${process.execPath}\nif(process.argv.includes('--version')){console.log('GitHub Copilot CLI 1.0.105.');process.exit(0);}\n${body}\n`;
  writeFileSync(executable, script("console.log(JSON.stringify({type:'tool.execution_start',data:{toolName:'bash'}}));setInterval(()=>{},1000);"), { mode: 0o700 });
  process.env.PATH = `${root}${path.delimiter}${previousPath}`;
  const input = { task: { taskId: 'fixture/profile', role: 'orchestrator', outputs: ['project-profile'] }, inputRevision: 'fixture' };
  const options = { capabilities, timeoutMs: 1000, localProvider: 'http://127.0.0.1:1234/v1' };
  await assert.rejects(runCopilot(input, options), /Unsupported Copilot event/);
  await assert.rejects(runCopilot(input, { ...options, capabilities: { ...capabilities, profileRevision: 'changed' } }), /changed verified/);
  writeFileSync(executable, script('setInterval(()=>{},1000);'));
  await assert.rejects(runCopilot(input, { ...options, timeoutMs: 50 }), /deadline/);
  const controller = new AbortController();
  const pending = runCopilot(input, { ...options, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});
