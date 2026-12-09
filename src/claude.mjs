import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';
import { validateResponse, workerPrompt } from './worker-contract.mjs';

const modelId = 'claude-sonnet-4-6';
const probeKey = 'agentic-commerce-local-probe-not-a-credential';
const systemPrompt = 'Use only the supplied task data. Native tools are disabled. Return one JSON object matching the supplied response contract, without Markdown fences.';
const keyHelper = "const key = process.env.AGENTIC_COMMERCE_CLAUDE_KEY; if (!key) process.exit(1); process.stdout.write(key);\n";
const controls = {
  CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
  CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_POLICY_SKILLS: '1', CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
  CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1',
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1', CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
  CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE: '1', CLAUDE_CODE_MAX_RETRIES: '0',
};

export function requireClaudeAuthentication(source = process.env) {
  requireValue(typeof source.ANTHROPIC_API_KEY === 'string' && source.ANTHROPIC_API_KEY.trim(),
    'Claude Code requires ANTHROPIC_API_KEY in your local environment. The isolated bare profile does not import subscription login or saved credentials; never paste the key into chat.');
}

export function claudeEnvironment(directory, { source = process.env, localProvider } = {}) {
  const env = Object.fromEntries(['PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL']
    .filter((key) => typeof source[key] === 'string').map((key) => [key, source[key]]));
  Object.assign(env, controls, { HOME: path.join(directory, 'home'), CLAUDE_CONFIG_DIR: path.join(directory, 'config'),
    TMPDIR: path.join(directory, 'tmp'), XDG_CONFIG_HOME: path.join(directory, 'home', '.config') });
  if (localProvider) {
    const url = new URL(localProvider);
    requireValue(url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password
      && url.pathname === '/' && !url.search && !url.hash,
    'Offline Claude validation requires an unauthenticated loopback provider root.');
    Object.assign(env, { ANTHROPIC_BASE_URL: url.origin, AGENTIC_COMMERCE_CLAUDE_KEY: probeKey });
  } else {
    requireClaudeAuthentication(source);
    env.AGENTIC_COMMERCE_CLAUDE_KEY = source.ANTHROPIC_API_KEY;
  }
  return env;
}

export function claudeArguments(directory = '<worker>') {
  // --json-schema installs a native StructuredOutput tool; validate the text response ourselves.
  // Helper-based auth keeps remote managed settings out of both probe and worker startup.
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const settings = { apiKeyHelper: `${quote(process.execPath)} ${quote(path.join(directory, 'key-helper.mjs'))}` };
  return ['--print', '--bare', '--output-format', 'stream-json', '--verbose', '--input-format', 'text',
    '--tools', '', '--disallowedTools', '*', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--no-chrome',
    '--max-turns', '1', '--permission-mode', 'dontAsk', '--model', modelId, '--system-prompt', systemPrompt,
    '--settings', JSON.stringify(settings)];
}

function profileRevision(version) {
  return digest(JSON.stringify({ version, model: modelId, controls, arguments: claudeArguments(), keyHelper,
    environment: 'fresh-home-config-tmp-explicit-key-helper-v1' }));
}

function temporaryProfile() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-claude-'));
  try {
    for (const name of ['home', 'config', 'tmp']) mkdirSync(path.join(directory, name), { mode: 0o700 });
    writeFileSync(path.join(directory, 'key-helper.mjs'), keyHelper, { flag: 'wx', mode: 0o600 });
    return directory;
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

export function verifyClaude() {
  requireValue(process.platform === 'linux' && !/microsoft/i.test(os.release()),
    'The initial Claude adapter supports Linux outside WSL only; other managed-policy sources are unverified.');
  try {
    lstatSync('/etc/claude-code');
    throw new Error('Managed /etc/claude-code configuration has not been validated by this adapter.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const directory = temporaryProfile();
  try {
    const check = spawnSync('claude', ['--bare', '--version'], { cwd: directory, encoding: 'utf8', timeout: 10000,
      env: claudeEnvironment(directory, { source: process.env, localProvider: 'http://127.0.0.1:1' }), maxBuffer: 64 * 1024 });
    requireValue(!check.error && check.status === 0, 'Claude Code CLI is unavailable. Install it separately; native compatibility has not been verified here.');
    const match = /^(2\.1\.(\d+)) \(Claude Code\)$/.exec(check.stdout.trim());
    requireValue(match && Number(match[2]) >= 286,
      'The initial Claude profile requires Claude Code 2.1.286 or newer within 2.1.x, plus a successful local capability probe.');
    return match[1];
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

export function claudeUsage(usage) {
  if (!usage || !['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .every((key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0)) return null;
  const input = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
  return Number.isSafeInteger(input) ? { input_tokens: input, output_tokens: usage.output_tokens } : null;
}

function invokeClaude(prompt, { version, timeoutMs = 60000, signal, localProvider, onActivity } = {}) {
  requireValue(!signal?.aborted, 'Claude task was cancelled.');
  const directory = temporaryProfile();
  let env;
  try { env = claudeEnvironment(directory, { localProvider }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
  return new Promise((resolve, reject) => {
    const child = spawn('claude', claudeArguments(directory), { cwd: directory, env,
      stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let failure, pending = '', size = 0, initialized = false, completed = false, assistantId, sessionId, text = '', result, usage;
    const events = [];
    const observed = new Set();
    const activity = (phase) => {
      if (observed.has(phase)) return;
      observed.add(phase);
      try { onActivity?.({ activity: phase }); } catch { /* Progress observers do not control execution. */ }
    };
    let forceFinish;
    const stop = (message) => {
      failure ??= new Error(message);
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
      catch { child.kill('SIGKILL'); }
      // Escaped descendants must not hold captured pipes and the deadline open indefinitely.
      forceFinish ??= setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(null); }, 250);
    };
    const abort = () => stop('Claude task was cancelled.');
    const timer = setTimeout(() => stop('Claude task exceeded its deadline.'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const empty = (value) => Array.isArray(value) && value.length === 0;
    const consume = (line) => {
      if (!line.trim() || failure) return;
      try {
        const event = JSON.parse(line);
        requireValue(!completed, 'Claude emitted activity after its final result.');
        if (event.type === 'system' && event.subtype === 'init') {
          requireValue(!initialized && event.cwd === directory && event.model === modelId && event.claude_code_version === version
            && event.permissionMode === 'dontAsk', 'Claude changed its startup profile.');
          requireValue(['tools', 'mcp_servers', 'skills', 'plugins', 'slash_commands'].every((key) => empty(event[key]))
            && ['agents', 'terminal_slash_commands', 'plugin_errors'].every((key) => event[key] === undefined || empty(event[key])),
          'Claude enabled native tools or ambient customization.');
          requireValue(typeof event.session_id === 'string' && event.session_id, 'Claude omitted its session identity.');
          sessionId = event.session_id; initialized = true;
        } else {
          requireValue(initialized && event.session_id === sessionId && !event.parent_tool_use_id && !event.agent_id,
            'Unexpected Claude session or subagent activity.');
          if (event.type === 'assistant') {
            const message = event.message;
            requireValue(!event.error && !event.aborted && message?.role === 'assistant' && message.model === modelId
              && typeof message.id === 'string' && (!assistantId || message.id === assistantId),
            'Claude changed models or attempted another native turn.');
            assistantId = message.id;
            requireValue(Array.isArray(message.content) && message.content.length > 0
              && message.content.every((block) => ['text', 'thinking', 'redacted_thinking'].includes(block.type)),
            'Unexpected Claude native tool activity.');
            for (const block of message.content) if (block.type === 'text') {
              requireValue(typeof block.text === 'string', 'Invalid Claude text response.'); text += block.text;
            }
            requireValue(Buffer.byteLength(text) <= 128 * 1024, 'Claude result exceeded 128 KiB.');
          } else if (event.type === 'result') {
            requireValue(event.subtype === 'success' && event.is_error === false && event.num_turns === 1
              && assistantId && event.result === text && event.stop_reason === 'end_turn'
              && empty(event.permission_denials) && !event.origin && !event.deferred_tool_use,
            'Claude failed, retried, or returned an incomplete native turn.');
            requireValue(event.modelUsage && Object.keys(event.modelUsage).length === 1 && Object.hasOwn(event.modelUsage, modelId),
              'Claude reported usage for an unexpected model.');
            result = JSON.parse(text); usage = claudeUsage(event.usage); completed = true;
          } else if (event.type === 'rate_limit_event') {
            requireValue(['allowed', 'allowed_warning'].includes(event.rate_limit_info?.status), 'Claude reported a rate limit.');
          } else throw new Error(`Unsupported Claude event: ${String(event.type).slice(0, 80)}`);
        }
        events.push(event);
        if (event.type === 'system' && event.subtype === 'init') activity('session-started');
        if (event.type === 'assistant') activity('response-started');
        if (event.type === 'result') activity('response-received');
      } catch (error) { stop(error.message); }
    };
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(forceFinish);
      signal?.removeEventListener('abort', abort);
      try {
        consume(pending);
        if (failure) throw failure;
        requireValue(code === 0 && completed, `Claude did not complete successfully (exit ${code}). Check CLI authentication and connectivity.`);
        resolve({ result, events, usage });
      } catch (error) { reject(error); }
      finally { clearTimeout(forceFinish); rmSync(directory, { recursive: true, force: true }); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > 2 * 1024 * 1024) return stop('Claude output exceeded 2 MiB.');
      pending += chunk;
      const lines = pending.split('\n'); pending = lines.pop(); lines.forEach(consume);
    });
    child.stderr.on('data', (chunk) => { size += chunk.length; if (size > 2 * 1024 * 1024) stop('Claude output exceeded 2 MiB.'); });
    child.on('error', (error) => stop(`Claude process could not start: ${error.code ?? 'unknown error'}`));
    child.stdin.on('error', () => {});
    child.once('close', finish);
    child.stdin.end(prompt);
  });
}

export async function probeClaudeCapabilities({ model = modelId, signal } = {}) {
  requireValue(model === modelId, `The initial Claude adapter supports only ${modelId}; automatic fallback is unavailable.`);
  const version = verifyClaude();
  const prompt = 'Return only {"ok":true}.';
  let captured, failure;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; if (Buffer.byteLength(body) > 256 * 1024) request.destroy(); });
    request.on('end', () => {
      try {
        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (request.method === 'HEAD' && request.url === '/api/hello' && !body) {
          requireValue(!request.headers.authorization && (request.headers['x-api-key'] === undefined || request.headers['x-api-key'] === probeKey),
            'Claude probe warming request contained unexpected authentication.');
          response.writeHead(404); response.end(); return;
        }
        requireValue(!captured && request.method === 'POST' && pathname === '/v1/messages'
          && !request.headers.authorization && request.headers['x-api-key'] === probeKey,
        'Claude probe must remain local with only its synthetic key and one model request.');
        const payload = JSON.parse(body);
        const texts = (content) => typeof content === 'string' ? [content]
          : Array.isArray(content) && content.every((block) => block.type === 'text' && typeof block.text === 'string') ? content.map((block) => block.text) : [];
        requireValue(payload.model === modelId && (payload.tools === undefined || (Array.isArray(payload.tools) && payload.tools.length === 0))
          && payload.messages?.length === 1 && payload.messages[0].role === 'user'
          && texts(payload.messages[0].content).join('') === prompt && texts(payload.system).join('') === systemPrompt,
        'Claude exposed tools, changed models, or attached ambient context in its capability probe.');
        captured = true;
        const content = '{"ok":true}';
        const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
        const message = { id: 'msg_probe', type: 'message', role: 'assistant', model: modelId,
          content: [{ type: 'text', text: content }], stop_reason: 'end_turn', stop_sequence: null, usage };
        if (payload.stream) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const send = (event) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
          send({ type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } });
          send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
          send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content } });
          send({ type: 'content_block_stop', index: 0 });
          send({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
          send({ type: 'message_stop' }); response.end();
        } else { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(message)); }
      } catch (error) { failure = error; response.writeHead(400); response.end('{}'); }
    });
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    let response;
    try { response = await invokeClaude(prompt, { version, timeoutMs: 10000, signal, localProvider: `http://127.0.0.1:${server.address().port}` }); }
    catch (error) { throw failure ?? error; }
    if (failure) throw failure;
    requireValue(captured && response.result?.ok === true, 'Claude capability probe did not complete.');
    return { platform: 'claude', version, model, profileRevision: profileRevision(version), tools: [], mode: 'context-only',
      probe: 'local-synthetic-key-provider', authenticatedServiceVerified: false, modelCatalogFrozen: false };
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

export async function verifyClaudeCapabilities(options) {
  requireClaudeAuthentication();
  return probeClaudeCapabilities(options);
}

export async function runClaude(input, options = {}) {
  const started = Date.now(), { capabilities } = options;
  requireValue(capabilities?.platform === 'claude' && capabilities.mode === 'context-only' && capabilities.model === modelId
    && capabilities.profileRevision === profileRevision(capabilities.version) && capabilities.probe === 'local-synthetic-key-provider'
    && Array.isArray(capabilities.tools) && capabilities.tools.length === 0,
  'Missing or changed verified Claude capability profile.');
  requireValue(verifyClaude() === capabilities.version, 'Claude CLI version changed after its capability probe.');
  const remaining = (options.timeoutMs ?? 60000) - (Date.now() - started);
  requireValue(remaining > 0, 'Claude task exceeded its deadline.');
  const response = await invokeClaude(workerPrompt(input), { ...options, version: capabilities.version, timeoutMs: remaining });
  return { ...response, result: validateResponse(response.result, input) };
}
