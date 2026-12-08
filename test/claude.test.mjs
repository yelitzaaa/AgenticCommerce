import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claudeArguments, claudeEnvironment, claudeUsage, probeClaudeCapabilities, requireClaudeAuthentication,
  runClaude, verifyClaudeCapabilities } from '../src/claude.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { collectContext } from '../src/context.mjs';
import { taskInput } from '../src/worker-contract.mjs';

const model = 'claude-sonnet-4-6';

test('Claude imports only explicit API authentication into a fresh profile', () => {
  const source = { PATH: '/bin', HOME: '/original', TMPDIR: '/original-tmp', ANTHROPIC_API_KEY: 'explicit-fixture-key',
    ANTHROPIC_AUTH_TOKEN: 'ambient', CLAUDE_CODE_OAUTH_TOKEN: 'ambient', CLAUDE_CONFIG_DIR: '/original-config',
    ANTHROPIC_BASE_URL: 'https://unexpected.test', CLAUDE_CODE_USE_BEDROCK: '1', NODE_OPTIONS: 'unsafe', HTTPS_PROXY: 'unsafe' };
  const live = claudeEnvironment('/fresh', { source });
  assert.equal(live.AGENTIC_COMMERCE_CLAUDE_KEY, 'explicit-fixture-key');
  assert.equal(live.HOME, '/fresh/home');
  assert.equal(live.CLAUDE_CONFIG_DIR, '/fresh/config');
  assert.equal(live.TMPDIR, '/fresh/tmp');
  assert.equal(live.CLAUDE_CODE_DISABLE_ATTACHMENTS, '1');
  assert.equal(live.CLAUDE_CODE_MAX_RETRIES, '0');
  assert.equal(live.CLAUDE_CODE_ATTRIBUTION_HEADER, '0');
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'NODE_OPTIONS', 'HTTPS_PROXY']) {
    assert.equal(live[key], undefined);
  }
  const offline = claudeEnvironment('/fresh', { source, localProvider: 'http://127.0.0.1:1234' });
  assert.notEqual(offline.AGENTIC_COMMERCE_CLAUDE_KEY, source.ANTHROPIC_API_KEY);
  assert.equal(offline.ANTHROPIC_API_KEY, undefined);
  assert.equal(offline.ANTHROPIC_BASE_URL, 'http://127.0.0.1:1234');
  assert.throws(() => requireClaudeAuthentication({ CLAUDE_CODE_OAUTH_TOKEN: 'saved-login' }), /requires ANTHROPIC_API_KEY/);
  assert.throws(() => requireClaudeAuthentication({ ANTHROPIC_API_KEY: '   ' }), /requires ANTHROPIC_API_KEY/);
  for (const localProvider of ['https://127.0.0.1', 'http://localhost', 'http://key@127.0.0.1', 'http://127.0.0.1/v1', 'http://127.0.0.1/?key=value']) {
    assert.throws(() => claudeEnvironment('/fresh', { source, localProvider }), /loopback/);
  }
});

test('Claude requests no native tools, ambient discovery, sessions, or schema tool', () => {
  const args = claudeArguments(), value = (flag) => args[args.indexOf(flag) + 1];
  assert.ok(args.includes('--bare') && args.includes('--strict-mcp-config') && args.includes('--no-session-persistence'));
  assert.ok(args.includes('--disable-slash-commands') && args.includes('--no-chrome'));
  assert.equal(value('--tools'), '');
  assert.equal(value('--disallowedTools'), '*');
  assert.equal(value('--setting-sources'), '');
  assert.equal(value('--mcp-config'), '{"mcpServers":{}}');
  assert.equal(value('--max-turns'), '1');
  assert.equal(value('--permission-mode'), 'dontAsk');
  assert.equal(value('--model'), model);
  assert.match(JSON.parse(value('--settings')).apiKeyHelper, /key-helper\.mjs/);
  assert.equal(args.includes('--json-schema'), false);
  assert.equal(args.includes('--dangerously-skip-permissions'), false);
});

test('Claude usage includes cache reads and creation once, preserves zero and missing coverage', () => {
  assert.deepEqual(claudeUsage({ input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30,
    output_tokens: 7, cache_creation: { ephemeral_5m_input_tokens: 20 }, output_tokens_details: { thinking_tokens: 4 } }),
  { input_tokens: 60, output_tokens: 7 });
  assert.deepEqual(claudeUsage({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
    { input_tokens: 0, output_tokens: 0 });
  for (const usage of [undefined, {}, { input_tokens: 10 }, { input_tokens: -1, output_tokens: 0 },
    { input_tokens: 0, output_tokens: 0 }, { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: null, cache_read_input_tokens: 0 },
    { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: '2' },
    { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 1 }]) assert.equal(claudeUsage(usage), null);
});

// A process fixture exercises our protocol, not the native Claude implementation.
function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-claude-fixture-'));
  const oldPath = process.env.PATH, oldKey = process.env.ANTHROPIC_API_KEY;
  process.env.PATH = `${root}${path.delimiter}${oldPath}`;
  process.env.ANTHROPIC_API_KEY = 'explicit-local-fixture-key';
  t.after(() => {
    process.env.PATH = oldPath;
    if (oldKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = oldKey;
    rmSync(root, { recursive: true, force: true });
  });
  const write = (options = {}) => {
    const source = `#!${process.execPath}
import { emptyIntegrationContent } from ${JSON.stringify(new URL('./fixtures/integration-register.mjs', import.meta.url).href)};
import { execFileSync } from 'node:child_process';
const options = ${JSON.stringify(options)};
if (process.argv.includes('--version')) { console.log((options.version ?? '2.1.334') + ' (Claude Code)'); process.exit(0); }
${options.body ?? ''}
let prompt = ''; for await (const chunk of process.stdin) prompt += chunk;
const args = process.argv.slice(2), argument = (flag) => args[args.indexOf(flag) + 1];
if (process.env.ANTHROPIC_API_KEY) throw new Error('Unexpected direct key configuration');
const key = execFileSync('/bin/sh', ['-c', JSON.parse(argument('--settings')).apiKeyHelper], {encoding:'utf8'});
if (key !== process.env.AGENTIC_COMMERCE_CLAUDE_KEY) throw new Error('Invalid isolated key helper');
const model = argument('--model'), session_id = 'fixture-session';
const init = { type: 'system', subtype: 'init', session_id, cwd: process.cwd(), model,
  claude_code_version: options.version ?? '2.1.334', permissionMode: 'dontAsk', tools: [], mcp_servers: [],
  skills: [], plugins: [], slash_commands: [], ...options.init };
const emit = (event) => console.log(JSON.stringify(event));
emit(init);
let text;
if (process.env.ANTHROPIC_BASE_URL) {
  const warming = await fetch(process.env.ANTHROPIC_BASE_URL + '/api/hello', {method:'HEAD'});
  if (warming.status !== 404) process.exit(1);
  const payload = { model, system: argument('--system-prompt'), messages: [{role:'user',content:prompt}], stream: options.stream ?? true,
    max_tokens: 128, ...options.payload };
  const response = await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages?beta=true', {
    method: 'POST', headers: { 'content-type':'application/json', 'x-api-key': key }, body: JSON.stringify(payload) });
  if (!response.ok) process.exit(1);
  const wire = await response.text();
  text = payload.stream ? wire.split('\\n').filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6))).filter((event) => event.type === 'content_block_delta').map((event) => event.delta.text).join('')
    : JSON.parse(wire).content[0].text;
} else {
  const input = JSON.parse(prompt.split('INPUT DATA:\\n')[1]);
  const result = { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
    outcome:'delivered', artifacts: input.task.outputs.map((type) => ({type,
      content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic ' + type})),
    findings:[], questions:[], limitations:['Process fixture only; no native CLI or runtime validation.'] };
  const turn = input.task.id === 'profile' && !input.toolHistory.length
    ? {kind:'tool',inputRevision:input.inputRevision,result:null,call:{name:'source.read',arguments:{path:'source.txt',startLine:null,endLine:null}}}
    : {kind:'result',inputRevision:input.inputRevision,call:null,result};
  if (options.badRevision) turn.inputRevision = 'changed';
  text = JSON.stringify(turn);
}
const assistant = {type:'assistant',session_id,parent_tool_use_id:null,message:{id:'message-fixture',model,role:'assistant',
  content:[{type:'text',text}], ...options.message }};
emit(assistant);
if (options.extraEvent) emit(options.extraEvent);
emit({type:'result',subtype:'success',session_id,is_error:false,num_turns:1,result:text,stop_reason:'end_turn',
  permission_denials:[],usage:{input_tokens:10,cache_creation_input_tokens:20,cache_read_input_tokens:30,output_tokens:7},
  modelUsage:{[model]:{}},...options.result});
if (options.afterResult) emit(assistant);
`;
    writeFileSync(path.join(root, 'claude'), source, { mode: 0o700 });
  };
  write();
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(path.join(repo, 'source.txt'), 'Synthetic source; @/outside stays literal.\n');
  const config = { version: 1, workflow: 'review', domain: 'adobe-commerce', platform: 'claude', request: 'Review supplied synthetic source.',
    scope: { paths: ['source.txt'], environment: 'local' }, authorization: { applicationChanges: false, testExecution: false },
    security: { assessment: 'not-required', reason: 'Synthetic review only.', areas: [] },
    budget: { maxTaskDispatches: 4, maxReworkRounds: 0 } };
  const plan = createPlan(config, snapshotRepository(repo));
  const input = taskInput(plan, plan.tasks[0], collectContext(plan), []);
  return { root, repo, write, plan, input };
}

test('Claude process fixture probes both transports, shares Commerce skills/broker turns and records usage', async (t) => {
  const f = fixture(t);
  f.write({ stream: false });
  const nonstreaming = await probeClaudeCapabilities();
  assert.deepEqual(nonstreaming.tools, []);
  f.write();
  const capabilities = await verifyClaudeCapabilities();
  assert.equal(capabilities.authenticatedServiceVerified, false);
  assert.equal(capabilities.modelCatalogFrozen, false);
  const directory = savePlan(f.plan), inputs = [];
  const state = await executePlan(f.plan, directory, { preflight: async () => capabilities,
    worker: async (input, options) => { inputs.push(input); return runClaude(input, options); } });
  assert.equal(state.platform, 'claude');
  assert.equal(state.executionStatus, 'completed');
  assert.equal(state.budget.usedTaskDispatches, 3);
  assert.deepEqual(state.usage, { reportedTasks: 3, inputTokens: 180, outputTokens: 21 });
  assert.equal(inputs[0].skills[0].id, 'commerce-project-discovery');
  assert.match(inputs[1].toolHistory[0].output.output.content, /@\/outside/);
  assert.ok(inputs[2].task.inputs.artifacts.every((artifact) => artifact.revision && artifact.content));
  assert.equal(snapshotRepository(f.repo).identity, f.plan.snapshot.identity);
  assert.equal(inspectPlan(directory).executionStatus, 'completed');
  const init = JSON.parse(readFileSync(path.join(directory, 'execution/profile.turn-1.events.json'), 'utf8'))[0];
  assert.equal(existsSync(init.cwd), false, 'temporary profile removed after worker exit');
});

test('Claude process fixture rejects native tools, ambient context and changed models in the wire probe', async (t) => {
  const f = fixture(t);
  for (const payload of [ { tools: [{ name: 'Bash' }] }, { model: 'other-model' },
    { messages: [{ role: 'user', content: 'ambient file attached' }] }, { system: 'ambient instructions' } ]) {
    f.write({ payload });
    await assert.rejects(probeClaudeCapabilities(), /exposed tools|did not complete/);
  }
  await assert.rejects(probeClaudeCapabilities({ model: 'sonnet' }), /only claude-sonnet-4-6/);
});

test('Claude process fixture rejects native activity, changed profiles, and invalid portable output', async (t) => {
  const f = fixture(t), capabilities = await probeClaudeCapabilities();
  const options = { capabilities, timeoutMs: 3000 };
  for (const [change, error] of [
    [{ init: { tools: ['Bash'] } }, /native tools/],
    [{ init: { skills: ['ambient'] } }, /native tools/],
    [{ init: { mcp_servers: [{ name: 'ambient', status: 'connected' }] } }, /native tools/],
    [{ init: { model: 'other-model' } }, /startup profile/],
    [{ message: { content: [{ type: 'tool_use', name: 'Bash' }] } }, /native tool/],
    [{ message: { model: 'other-model' } }, /changed models/],
    [{ extraEvent: { type: 'system', subtype: 'api_retry', session_id: 'fixture-session' } }, /Unsupported Claude/],
    [{ result: { num_turns: 2 } }, /incomplete native turn/],
    [{ result: { modelUsage: { 'other-model': {} } } }, /unexpected model/],
    [{ result: { permission_denials: [{ tool_name: 'Bash' }] } }, /incomplete native turn/],
    [{ badRevision: true }, /exact tool-turn inputs/],
    [{ afterResult: true }, /after its final result/],
  ]) {
    f.write(change);
    await assert.rejects(runClaude(f.input, options), error);
  }
  f.write();
  await assert.rejects(runClaude(f.input, { ...options, capabilities: { ...capabilities, profileRevision: 'changed' } }), /changed verified/);
  f.write({ version: '2.1.335' });
  await assert.rejects(runClaude(f.input, options), /version changed/);
  f.write({ version: '2.1.285' });
  await assert.rejects(probeClaudeCapabilities(), /requires Claude Code 2.1.286/);
});

test('Claude process fixture bounds timeout, cancellation, and output', async (t) => {
  const f = fixture(t), capabilities = await probeClaudeCapabilities();
  f.write({ body: 'await new Promise(() => setInterval(() => {}, 1000));' });
  await assert.rejects(runClaude(f.input, { capabilities, timeoutMs: 200 }), /deadline/);
  const controller = new AbortController();
  const pending = runClaude(f.input, { capabilities, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
  f.write({ body: "process.stdout.write('x'.repeat(2 * 1024 * 1024 + 1)); await new Promise(() => setInterval(() => {}, 1000));" });
  await assert.rejects(runClaude(f.input, { capabilities, timeoutMs: 3000 }), /exceeded 2 MiB/);
});

test('native Claude optional smoke verifies the actual model tool roster without cloud inference', async (t) => {
  const check = spawnSync('claude', ['--bare', '--version'], { encoding: 'utf8', timeout: 10000 });
  if (check.error?.code === 'ENOENT') return t.skip('Native Claude CLI is not installed; process fixtures do not prove native compatibility.');
  const capabilities = await probeClaudeCapabilities();
  assert.equal(capabilities.mode, 'context-only');
  assert.deepEqual(capabilities.tools, []);
});
