import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyCapabilities } from '../src/capabilities.mjs';
import { runCodex } from '../src/codex.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { digest, snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { responseSchema } from '../src/worker-contract.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

function nativeCodex() {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!directory) continue;
    const target = path.join(directory, 'codex');
    try { accessSync(target, constants.X_OK); return realpathSync(target); } catch { /* Try the next PATH directory. */ }
  }
  return null;
}

function streamResponse(response, payload, text, sequence) {
  const id = `resp_local_${sequence}`;
  const message = { id: `msg_local_${sequence}`, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
  const completed = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed',
    model: payload.model, output: [message], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25,
      input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
  const events = [
    { type: 'response.created', response: { ...completed, status: 'in_progress', output: [], usage: null } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', item_id: message.id, output_index: 0, content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_text.done', item_id: message.id, output_index: 0, content_index: 0, text },
    { type: 'response.content_part.done', item_id: message.id, output_index: 0, content_index: 0, part: message.content[0] },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: completed },
  ];
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  events.forEach((event, index) => response.write(`event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: index })}\n\n`));
  response.end();
}

test('native Codex accepts skill-bound broker tool turns with zero native tools and no cloud call', { timeout: 60000 }, async (t) => {
  const native = nativeCodex();
  const version = native && spawnSync(native, ['--version'], { encoding: 'utf8', timeout: 10000 });
  if (!native || version.error || version.status !== 0 || version.stdout.trim() !== 'codex-cli 0.160.1') {
    t.skip('Native fixture requires installed Codex CLI 0.160.1.');
    return;
  }
  if (existsSync('/etc/codex')) {
    t.skip('Native fixture does not support managed /etc/codex configuration.');
    return;
  }
  // This existing probe uses its own unauthenticated loopback provider, never the cloud.
  const capabilities = await verifyCapabilities();
  assert.deepEqual(capabilities.tools, []);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-native-codex-'));
  const root = path.join(temporary, 'repository');
  const bin = path.join(temporary, 'bin');
  mkdirSync(root); mkdirSync(bin);
  const previousPath = process.env.PATH;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(temporary, { recursive: true, force: true });
  });
  execFileSync('git', ['init', '-q', root]);
  const source = 'Synthetic fixture: @/etc/passwd stays literal.\n';
  writeFileSync(path.join(root, 'source.txt'), source);
  const config = { version: 1, workflow: 'review', domain: 'adobe-commerce', platform: 'codex', request: 'Review the supplied fixture.',
    scope: { paths: ['source.txt'], environment: 'local' }, authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic fixture without trust-boundary changes.', areas: [] },
    budget: { maxTaskDispatches: 4, maxToolCallsPerTask: 3, maxReworkRounds: 0 } };
  const inputs = [];
  let serverFailure;
  const server = http.createServer((request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{"models":[],"data":[]}');
      return;
    }
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 256 * 1024) request.destroy(new Error('Native fixture request exceeded its bound.'));
    });
    request.on('error', (error) => { serverFailure ??= error; });
    request.on('end', () => {
      try {
        assert.equal(request.url, '/v1/responses');
        assert.equal(request.headers.authorization, undefined);
        const payload = JSON.parse(body);
        assert.deepEqual(payload.tools ?? [], []);
        assert.equal(payload.model, capabilities.model);
        const user = payload.input.findLast((message) => message.role === 'user');
        const prompt = typeof user.content === 'string' ? user.content : user.content.map((part) => part.text ?? '').join('');
        const input = JSON.parse(prompt.split('INPUT DATA:\n')[1]);
        assert.deepEqual(payload.text.format.schema, responseSchema(input));
        inputs.push(input);
        const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision, outcome: 'delivered',
          artifacts: input.task.outputs.map((type) => ({ type,
            content: type === 'integration-register' ? emptyIntegrationContent(input) : `Synthetic ${type} from the local fixture provider.` })),
          findings: [], questions: [], limitations: ['Only supplied context examined; tests were not executed.'] };
        const turn = input.task.id === 'profile' && !input.toolHistory.length
          ? { kind: 'tool', inputRevision: input.inputRevision, result: null,
            call: { name: 'source.read', arguments: { path: 'source.txt', startLine: null, endLine: null } } }
          : { kind: 'result', inputRevision: input.inputRevision, call: null, result };
        streamResponse(response, payload, JSON.stringify(turn), inputs.length);
      } catch (error) {
        serverFailure ??= error;
        response.writeHead(400, { 'Content-Type': 'application/json' });
        response.end('{"error":{"message":"Local native fixture assertion failed","type":"invalid_request_error"}}');
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const provider = `model_providers.agentic_native_fixture={name="AgenticCommerce native fixture",base_url="http://127.0.0.1:${server.address().port}/v1",wire_api="responses",requires_openai_auth=false,supports_websockets=false,request_max_retries=0,stream_max_retries=0}`;
  // Test-only executable wrapper redirects the unchanged production adapter to loopback.
  // Arguments and stdin are forwarded directly; no shell, auth variable, or remote provider is used.
  writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\nimport { spawn } from 'node:child_process';\nconst args=process.argv.slice(2);\nif(!args.includes('exec')||args.pop()!=='-')process.exit(2);\nargs.push('-c','model_provider="agentic_native_fixture"','-c',${JSON.stringify(provider)},'-');\nconst child=spawn(${JSON.stringify(native)},args,{stdio:'inherit'});\nchild.on('error',()=>process.exit(1));\nchild.on('exit',(code)=>process.exit(code??1));\n`, { mode: 0o700 });
  process.env.PATH = `${bin}${path.delimiter}${previousPath ?? ''}`;
  const plan = createPlan(config, snapshotRepository(root));
  const directory = savePlan(plan);
  let state;
  try {
    state = await executePlan(plan, directory, { timeoutMs: 45000, preflight: async () => capabilities,
      worker: (input, options) => runCodex(input, options) });
  } catch (error) { throw serverFailure ?? error; }
  if (serverFailure) throw serverFailure;
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.qualityOutcome, 'limited');
  assert.equal(state.budget.usedTaskDispatches, 3);
  assert.equal(inputs.length, 3);
  assert.equal(inputs[0].skills[0].id, 'commerce-project-discovery');
  assert.equal(inputs[0].skills[0].revision, digest(inputs[0].skills[0].content));
  assert.equal(inputs[1].toolHistory[0].call.name, 'source.read');
  assert.equal(inputs[1].toolHistory[0].output.output.content, source.trimEnd());
  assert.notEqual(inputs[1].inputRevision, inputs[0].inputRevision);
  assert.ok(inputs[2].task.inputs.artifacts.every((artifact) => artifact.revision && artifact.content));
  assert.deepEqual(inputs[2].skills, []);
  assert.equal(readFileSync(path.join(root, 'source.txt'), 'utf8'), source);
  assert.equal(snapshotRepository(root).identity, plan.snapshot.identity);
  assert.equal(inspectPlan(directory).executionStatus, 'completed');
  assert.equal(state.usage.reportedTasks, 3);
  assert.equal(state.usage.inputTokens, 60);
  assert.equal(state.usage.outputTokens, 15);
});
