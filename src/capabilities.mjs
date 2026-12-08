import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexArguments, verifyCodex, workerEnvironment } from './codex.mjs';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';

export function validateToolRoster(tools) {
  requireValue(Array.isArray(tools), 'Capability probe did not expose a tool roster.');
  const roster = tools.map((tool) => ({ type: tool.type, name: tool.name ?? null }));
  requireValue(roster.length === 0, 'Codex exposed a tool outside the context-only capability profile.');
  return roster;
}

export async function verifyCapabilities({ model } = {}) {
  const version = verifyCodex();
  const bundled = spawnSync('codex', ['debug', 'models', '--bundled'], { encoding: 'utf8', env: workerEnvironment(), timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  requireValue(!bundled.error && bundled.status === 0, 'The bundled Codex model catalog is unavailable.');
  const models = JSON.parse(bundled.stdout).models;
  requireValue(Array.isArray(models) && models.length, 'The bundled Codex model catalog is empty.');
  const selected = model ? models.find((entry) => entry.slug === model) : [...models].sort((a, b) => a.priority - b.priority)[0];
  requireValue(selected, 'The requested model is absent from the verified bundled catalog.');
  const catalog = { models: [selected] };
  const profile = { version, model: selected.slug, catalog, catalogRevision: digest(JSON.stringify(catalog)) };
  const directory = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-probe-'));
  writeFileSync(path.join(directory, 'models.json'), JSON.stringify(catalog), { flag: 'wx', mode: 0o600 });
  writeFileSync(path.join(directory, 'schema.json'), JSON.stringify({
    type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false,
  }), { flag: 'wx', mode: 0o600 });
  let child;
  let captured;
  let failure;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET') return response.end('{"models":[],"data":[]}');
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 256 * 1024) { failure = new Error('Capability probe request exceeded its limit.'); request.destroy(); }
    });
    request.on('end', () => {
      try {
        requireValue(request.url === '/v1/responses' && !request.headers.authorization, 'Capability probe must remain local and unauthenticated.');
        const payload = JSON.parse(body);
        requireValue(payload.model === profile.model, 'Capability probe resolved a different model.');
        captured = validateToolRoster(Object.hasOwn(payload, 'tools') ? payload.tools : []);
      } catch (error) { failure = error; }
      response.writeHead(400);
      response.end('{"error":{"message":"Offline capability probe complete","type":"invalid_request_error","code":"probe_complete"}}');
      child.kill('SIGKILL');
    });
  });
  let timer;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const args = codexArguments(directory, profile);
    args.pop();
    args.push('-c', 'model_provider="agentic_probe"',
      '-c', `model_providers.agentic_probe={name="AgenticCommerce offline probe",base_url="http://127.0.0.1:${server.address().port}/v1",wire_api="responses",requires_openai_auth=false,supports_websockets=false,request_max_retries=0,stream_max_retries=0}`, '-');
    child = spawn('codex', args, { cwd: directory, env: workerEnvironment(), stdio: ['pipe', 'ignore', 'ignore'] });
    timer = setTimeout(() => { failure ??= new Error('Codex capability probe timed out.'); child.kill('SIGKILL'); }, 10000);
    child.stdin.on('error', () => {});
    child.stdin.end('Return {"ok":true}.');
    await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    if (failure) throw failure;
    requireValue(captured, 'Codex capability probe did not receive a model request.');
    return { ...profile, tools: captured, mode: 'context-only', probe: 'local-unauthenticated-provider' };
  } finally {
    clearTimeout(timer);
    if (child && child.exitCode === null) child.kill('SIGKILL');
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
}
