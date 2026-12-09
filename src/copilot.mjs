import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';
import { validateResponse, workerPrompt } from './worker-contract.mjs';

const version = 'GitHub Copilot CLI 1.0.105.';
const modelId = 'gpt-6.1-sol';
const noTools = 'agentic_commerce_context_only_no_tools';
const settings = {
  autoUpdate: false, disableAllHooks: true, memory: false, 'ide.autoConnect': false,
  extensions: { enabled: false }, dynamicRetrieval: { skills: false },
  disabledSkills: ['customize-cloud-agent', 'github-pr-media'],
  disabledMcpServers: ['WorkIQ', 'browser-use', 'computer-use', 'github-copilot-browser', 'github-mcp-server', 'githubiq'],
  enabledPlugins: {}, extraKnownMarketplaces: {}, continueOnAutoMode: false,
  'customAgents.defaultLocalOnly': true,
};

export function requireCopilotAuthentication(source = process.env) {
  requireValue(typeof source.COPILOT_GITHUB_TOKEN === 'string' && source.COPILOT_GITHUB_TOKEN.trim(),
    'Copilot requires COPILOT_GITHUB_TOKEN in your local environment. Personal Copilot configuration and saved auth files are not imported; never paste the token into chat.');
}

export function copilotEnvironment(home, { source = process.env, localProvider } = {}) {
  const env = Object.fromEntries(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR']
    .filter((key) => typeof source[key] === 'string').map((key) => [key, source[key]]));
  Object.assign(env, { COPILOT_HOME: home, COPILOT_AUTO_UPDATE: 'false', USE_TGREP: 'false' });
  if (localProvider) {
    const url = new URL(localProvider);
    requireValue(url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password,
      'Offline Copilot validation requires an unauthenticated loopback provider.');
    Object.assign(env, { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: url.href,
      COPILOT_PROVIDER_TYPE: 'openai', COPILOT_PROVIDER_WIRE_API: 'responses', COPILOT_PROVIDER_TRANSPORT: 'http',
      COPILOT_PROVIDER_MODEL_ID: modelId, COPILOT_MODEL: modelId });
  } else {
    requireCopilotAuthentication(source);
    env.COPILOT_GITHUB_TOKEN = source.COPILOT_GITHUB_TOKEN;
  }
  return env;
}

export function copilotArguments(directory) {
  return ['--no-auto-update', '--no-custom-instructions', '--disable-builtin-mcps',
    ...settings.disabledMcpServers.flatMap((name) => ['--disable-mcp-server', name]),
    '--no-ask-user', '--no-experimental', '--no-bash-env', '--sync-session=off',
    '--disable-client-telemetry', '--no-color', '--output-format', 'json', '--stream', 'off', '--log-level', 'none',
    '--available-tools', noTools, '--deny-tool', 'shell,write,read,url,memory', '--model', modelId,
    '--context', 'default', '--usage-output-file', path.join(directory, 'usage.json')];
}

function profileRevision() {
  return digest(JSON.stringify({ version, model: modelId, settings, arguments: copilotArguments('<worker>') }));
}

export function verifyCopilot() {
  requireValue(process.platform === 'linux', 'The Copilot isolation profile has only been exercised on Linux.');
  requireValue(!existsSync('/etc/github-copilot'), 'Managed Copilot configuration has not been validated by this adapter.');
  const check = spawnSync('copilot', ['--no-auto-update', '--version'], {
    encoding: 'utf8', timeout: 10000,
    env: Object.fromEntries(['PATH', 'HOME', 'LANG'].filter((key) => process.env[key]).map((key) => [key, process.env[key]])),
  });
  requireValue(!check.error && check.status === 0, 'Copilot CLI is unavailable. Install it separately.');
  requireValue(check.stdout.trim().split('\n')[0] === version, 'Only Copilot CLI 1.0.105 has an exercised isolation profile.');
  return version;
}

function invokeCopilot(prompt, { timeoutMs = 60000, signal, localProvider, onActivity } = {}) {
  requireValue(!signal?.aborted, 'Copilot task was cancelled.');
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-copilot-'));
  const home = path.join(directory, 'home');
  let env;
  try {
    env = copilotEnvironment(home, { localProvider });
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ ...settings, ignoredSkillsLocations: [os.homedir()] }), { flag: 'wx', mode: 0o600 });
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
  return new Promise((resolve, reject) => {
    const child = spawn('copilot', copilotArguments(directory), {
      cwd: directory, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    let failure, pending = '', size = 0, result, completed = false, calls = 0;
    const events = [];
    const observed = new Set();
    const activity = (phase) => {
      if (observed.has(phase)) return;
      observed.add(phase);
      try { onActivity?.({ activity: phase }); } catch { /* Progress observers do not control execution. */ }
    };
    const stop = (message) => {
      failure ??= new Error(message);
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
      catch { child.kill('SIGKILL'); }
    };
    const abort = () => stop('Copilot task was cancelled.');
    const timer = setTimeout(() => stop('Copilot task exceeded its deadline.'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const consume = (line) => {
      if (!line.trim() || failure) return;
      try {
        const event = JSON.parse(line), data = event.data ?? {};
        if (data.model) requireValue(data.model === modelId, 'Copilot changed the selected model.');
        switch (event.type) {
          case 'session.skills_loaded':
            requireValue(Array.isArray(data.skills) && data.skills.every((skill) => skill.source === 'builtin'
              && skill.enabled === false && settings.disabledSkills.includes(skill.name)), 'Copilot loaded an unexpected skill.');
            break;
          case 'session.mcp_servers_loaded':
            requireValue(Array.isArray(data.servers) && data.servers.every((server) => server.status === 'disabled'), 'Copilot enabled an MCP server.');
            break;
          case 'session.info':
            requireValue(data.infoType === 'configuration' && (data.message?.startsWith('Disabled tools: ')
              || data.message === `Unknown tool name in the tool allowlist: "${noTools}"`), 'Unexpected Copilot startup configuration.');
            break;
          case 'session.tools_updated': break;
          case 'user.message':
            requireValue(data.content === prompt && data.transformedContent?.endsWith(prompt)
              && /^<current_datetime>[^<]+<\/current_datetime>\n\n$/.test(data.transformedContent.slice(0, -prompt.length)),
            'Copilot transformed the bounded prompt or attached additional content.');
            break;
          case 'model.call_start':
            requireValue(++calls === 1, 'Copilot attempted another model call.');
            break;
          case 'assistant.message':
            requireValue(!result && Array.isArray(data.toolRequests) && data.toolRequests.length === 0, 'Unexpected Copilot tool activity or additional response.');
            requireValue(typeof data.content === 'string' && Buffer.byteLength(data.content) <= 128 * 1024, 'Copilot result exceeded its limit.');
            result = JSON.parse(data.content);
            break;
          case 'model.call_finished': requireValue(data.outcome === 'success', 'Copilot model call failed.'); break;
          case 'model.call_final_result': requireValue(data.result === 'success', 'Copilot model call failed.'); break;
          case 'result':
            requireValue(event.exitCode === 0 && event.usage?.codeChanges?.linesAdded === 0
              && event.usage.codeChanges.linesRemoved === 0 && event.usage.codeChanges.filesModified?.length === 0,
            'Copilot failed or reported application changes.');
            completed = true;
            break;
          case 'assistant.turn_start': case 'assistant.turn_end': case 'assistant.idle': break;
          default: throw new Error(`Unsupported Copilot event: ${String(event.type).slice(0, 80)}`);
        }
        events.push(event);
        if (event.type === 'session.info') activity('session-started');
        if (event.type === 'assistant.turn_start' || event.type === 'model.call_start') activity('response-started');
        if (event.type === 'assistant.message') activity('response-received');
      } catch (error) { stop(error.message); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > 2 * 1024 * 1024) return stop('Copilot output exceeded 2 MiB.');
      pending += chunk;
      const lines = pending.split('\n'); pending = lines.pop(); lines.forEach(consume);
    });
    child.stderr.on('data', (chunk) => { size += chunk.length; if (size > 2 * 1024 * 1024) stop('Copilot output exceeded 2 MiB.'); });
    child.on('error', (error) => { failure = new Error(`Copilot process could not start: ${error.code ?? 'unknown error'}`); });
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      try {
        consume(pending);
        if (failure) throw failure;
        requireValue(code === 0 && completed && calls === 1 && result,
          `Copilot did not complete (exit ${code}, model calls ${calls}, final event ${completed}). Check the explicit token, account access, and connectivity.`);
        let usage = null;
        const file = path.join(directory, 'usage.json');
        if (existsSync(file)) {
          const stats = JSON.parse(readFileSync(file, 'utf8'));
          if (Number.isSafeInteger(stats.lastCallInputTokens) && stats.lastCallInputTokens >= 0
            && Number.isSafeInteger(stats.lastCallOutputTokens) && stats.lastCallOutputTokens >= 0) {
            usage = { input_tokens: stats.lastCallInputTokens, output_tokens: stats.lastCallOutputTokens };
          }
        }
        resolve({ result, events, usage });
      } catch (error) { reject(error); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    });
    child.stdin.end(prompt);
  });
}

export async function probeCopilotCapabilities({ model = modelId, signal } = {}) {
  verifyCopilot();
  requireValue(model === modelId, `The Copilot adapter currently supports only ${modelId}; automatic fallback is unavailable.`);
  let captured;
  let failure;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; if (body.length > 256 * 1024) request.destroy(); });
    request.on('end', () => {
      try {
        requireValue(!captured && request.url === '/v1/responses' && !request.headers.authorization, 'Copilot probe must remain local and unauthenticated.');
        const payload = JSON.parse(body);
        requireValue(payload.model === modelId && (!Object.hasOwn(payload, 'tools') || (Array.isArray(payload.tools) && payload.tools.length === 0)),
          'Copilot exposed tools or changed the model in its capability probe.');
        captured = { model: payload.model, tools: payload.tools ?? [] };
      } catch (error) { failure = error; }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: 'resp_probe', object: 'response', created_at: Math.floor(Date.now() / 1000),
        status: 'completed', model: modelId, output: [{ id: 'msg_probe', type: 'message', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: '{"ok":true}', annotations: [] }] }], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } }));
    });
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const response = await invokeCopilot('Return only {"ok":true}.', { timeoutMs: 10000, signal, localProvider: `http://127.0.0.1:${server.address().port}/v1` });
    if (failure) throw failure;
    requireValue(captured && response.result?.ok === true, 'Copilot capability probe did not complete.');
    return { platform: 'copilot', version, model, profileRevision: profileRevision(), tools: [], mode: 'context-only',
      probe: 'local-unauthenticated-provider', authenticatedServiceVerified: false, modelCatalogFrozen: false };
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

export async function verifyCopilotCapabilities(options) {
  requireCopilotAuthentication();
  return probeCopilotCapabilities(options);
}

export async function runCopilot(input, options = {}) {
  const started = Date.now();
  const { capabilities } = options;
  requireValue(capabilities?.platform === 'copilot' && capabilities.version === version && capabilities.model === modelId
    && capabilities.profileRevision === profileRevision() && Array.isArray(capabilities.tools) && capabilities.tools.length === 0,
  'Missing or changed verified Copilot capability profile.');
  verifyCopilot();
  const remaining = (options.timeoutMs ?? 60000) - (Date.now() - started);
  requireValue(remaining > 0, 'Copilot task exceeded its deadline.');
  const response = await invokeCopilot(workerPrompt(input), { ...options, timeoutMs: remaining });
  return { ...response, result: validateResponse(response.result, input) };
}
