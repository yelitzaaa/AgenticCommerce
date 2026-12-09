import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';
import { responseSchema, validateResponse, workerPrompt } from './worker-contract.mjs';

const disabled = [
  'shell_tool', 'view_image', 'image_generation', 'apps', 'plugins', 'remote_plugin',
  'memories', 'multi_agent', 'multi_agent_v2', 'hooks', 'code_mode', 'code_mode_host',
  'code_mode_only', 'request_permissions_tool', 'enable_mcp_apps', 'skill_search', 'skill_mcp_dependency_install',
  'goals', 'default_mode_request_user_input',
];

export function workerEnvironment(source = process.env) {
  // Preserve the existing auth location without forwarding provider keys, tokens, proxies, or shell configuration.
  return Object.fromEntries(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'CODEX_HOME']
    .filter((key) => typeof source[key] === 'string').map((key) => [key, source[key]]));
}

export function codexArguments(directory, capabilities) {
  return ['--no-daemon', '--strict-config', '-a', 'never', 'exec',
    '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
    '--sandbox', 'read-only', '--json', '--color', 'never',
    ...disabled.flatMap((feature) => ['--disable', feature]),
    '--enable', 'skip_host_skill_discovery',
    ...['web_search="disabled"', 'mcp_servers={}', 'skills.bundled.enabled=false',
      'skills.include_instructions=false', 'project_doc_max_bytes=0', 'notify=[]',
      'shell_environment_policy.inherit="none"', 'suppress_unstable_features_warning=true'].flatMap((setting) => ['-c', setting]),
    '-c', `model=${JSON.stringify(capabilities.model)}`,
    '-c', `model_catalog_json=${JSON.stringify(path.join(directory, 'models.json'))}`,
    '--output-schema', path.join(directory, 'schema.json'),
    '--output-last-message', path.join(directory, 'result.json'), '-'];
}

export function verifyCodex() {
  const check = spawnSync('codex', ['--version'], { encoding: 'utf8', env: workerEnvironment(), timeout: 10000 });
  requireValue(!check.error && check.status === 0, 'Codex CLI is unavailable. Install and authenticate it separately.');
  const version = check.stdout.trim();
  requireValue(version === 'codex-cli 0.160.1', `Unsupported Codex isolation profile: ${version}. Only 0.160.1 has been exercised.`);
  requireValue(!existsSync('/etc/codex'), 'This adapter has not validated managed /etc/codex configuration; execution is unavailable.');
  return version;
}

export function runCodex(input, { capabilities, timeoutMs = 60000, signal, onActivity } = {}) {
  requireValue(capabilities?.model && capabilities.catalogRevision === digest(JSON.stringify(capabilities.catalog)), 'Missing or changed verified model capability profile.');
  requireValue(!signal?.aborted, 'Codex task was cancelled.');
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-worker-'));
  writeFileSync(path.join(directory, 'models.json'), JSON.stringify(capabilities.catalog), { flag: 'wx', mode: 0o600 });
  writeFileSync(path.join(directory, 'schema.json'), JSON.stringify(responseSchema(input)), { flag: 'wx', mode: 0o600 });
  const instructions = workerPrompt(input);
  return new Promise((resolve, reject) => {
    const child = spawn('codex', codexArguments(directory, capabilities), {
      cwd: directory, env: workerEnvironment(), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    let failure;
    let pending = '';
    let size = 0;
    let completed = false;
    let usage = null;
    const events = [];
    const observed = new Set();
    const activity = (phase) => {
      if (observed.has(phase)) return;
      observed.add(phase);
      try { onActivity?.({ activity: phase }); } catch { /* Progress observers do not control execution. */ }
    };
    const stop = (message) => {
      failure ??= new Error(message);
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { child.kill('SIGKILL'); }
    };
    const abort = () => stop('Codex task was cancelled.');
    const timer = setTimeout(() => stop('Codex task exceeded its deadline.'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const consume = (line) => {
      if (!line.trim() || failure) return;
      try {
        const event = JSON.parse(line);
        if (event.type === 'error' || event.type === 'turn.failed') throw new Error('Codex reported a failed turn.');
        if (event.item?.type === 'error') {
          const message = String(event.item.message ?? 'worker error');
          if (message === 'Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.') {
            events.push(event);
            return;
          }
          throw new Error(`Codex: ${message.slice(0, 500)}`);
        }
        if (event.type === 'item.started' || event.type === 'item.completed' || event.type === 'item.updated') {
          requireValue(['agent_message', 'reasoning'].includes(event.item?.type), `Unexpected worker tool activity: ${event.item?.type}`);
        } else {
          requireValue(['thread.started', 'turn.started', 'turn.completed'].includes(event.type), `Unsupported Codex event: ${event.type}`);
        }
        if (event.type === 'turn.completed') { completed = true; usage = event.usage ?? null; }
        events.push(event);
        if (event.type === 'thread.started') activity('session-started');
        if (event.type === 'turn.started') activity('response-started');
        if (event.type === 'item.completed' && event.item.type === 'agent_message') activity('response-received');
      } catch (error) { stop(error.message); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      size += Buffer.byteLength(chunk);
      if (size > 2 * 1024 * 1024) return stop('Codex output exceeded 2 MiB.');
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      lines.forEach(consume);
    });
    child.stderr.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) stop('Codex output exceeded 2 MiB.');
    });
    child.on('error', (error) => { failure = new Error(`Codex process could not start: ${error.code ?? 'unknown error'}`); });
    child.stdin.on('error', () => { /* Exit handling reports startup or transport failure. */ });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      try {
        consume(pending);
        if (failure) throw failure;
        requireValue(code === 0 && completed, `Codex did not complete successfully (exit ${code}). Check CLI authentication and connectivity.`);
        const body = readFileSync(path.join(directory, 'result.json'), 'utf8');
        requireValue(Buffer.byteLength(body) <= 128 * 1024, 'Worker result exceeded 128 KiB.');
        resolve({ result: validateResponse(JSON.parse(body), input), events, usage });
      } catch (error) { reject(error); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    });
    child.stdin.end(instructions);
  });
}
