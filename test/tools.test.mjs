import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { digest } from '../src/snapshot.mjs';
import { executeContextTool, executeTool, taskTools, toolCatalog, validateCheckResult, validateChecks } from '../src/tools.mjs';

function fixture(files = { 'source.mjs': 'export const value = 2;\n', 'AGENTS.md': 'Preserve unrelated work.\n' }) {
  const entries = Object.entries(files).map(([name, content]) => ({ path: name, content, hash: digest(content),
    lines: content ? content.replace(/\n$/, '').split('\n').length : 0 }));
  const context = { files: entries, revision: digest(JSON.stringify(entries)), limitations: [] };
  const config = { workflow: 'feature', authorization: { applicationChanges: true, testExecution: true },
    scope: { paths: Object.keys(files).filter((name) => name !== 'AGENTS.md') },
    checks: [{ id: 'unit', command: [process.execPath, '-e', 'process.stdout.write("passed")'], timeoutSeconds: 2 }] };
  const input = { task: { id: 'validate', role: 'qa', workflow: 'feature',
    scope: { paths: [...config.scope.paths], actions: ['test.execute'] } }, context,
  candidate: { revision: digest('synthetic-candidate') } };
  return { input, config };
}

const call = (name, args) => ({ name, arguments: args });
const names = (value) => value.map((definition) => definition.name);
const checkCall = call('check.run', { id: 'unit' });

test('tool catalog and task permissions expose only role-authorized portable tools', () => {
  const { input, config } = fixture();
  assert.deepEqual(names(toolCatalog()), ['source.read', 'source.search', 'patch.validate', 'check.run']);
  const copy = toolCatalog(); copy[0].name = 'arbitrary';
  assert.equal(toolCatalog()[0].name, 'source.read');
  assert.deepEqual(names(taskTools({ config }, input.task)), ['source.read', 'source.search', 'check.run']);
  const developer = { ...input.task, id: 'implement', role: 'developer' };
  assert.deepEqual(names(taskTools({ config }, developer)), ['source.read', 'source.search', 'patch.validate']);
  for (const task of [{ ...developer, id: 'investigate' }, { ...developer, role: 'code-reviewer' },
    { ...input.task, id: 'reproduce' }, { ...input.task, scope: { actions: [] } }]) {
    assert.deepEqual(names(taskTools({ config }, task)), ['source.read', 'source.search']);
  }
  assert.deepEqual(names(taskTools({ config: { ...config, authorization: {} } }, developer)), ['source.read', 'source.search']);
  assert.deepEqual(names(taskTools({ config: { ...config, checks: [] } }, input.task)), ['source.read', 'source.search']);
});

test('configured checks require authorization and exact bounded argv declarations', () => {
  const { config } = fixture();
  assert.equal(validateChecks(config), config);
  assert.doesNotThrow(() => validateChecks({ authorization: { testExecution: false } }));
  const check = config.checks[0];
  for (const bad of [
    { ...config, authorization: { testExecution: false } },
    ...['planning', 'review', 'investigate', 'audit', 'clarify'].map((workflow) => ({ ...config, workflow })),
    { ...config, checks: [check, check] },
    { ...config, checks: [check, { ...check, id: 'two' }, { ...check, id: 'three' }, { ...check, id: 'four' }] },
    ...[{ ...check, env: { TOKEN: 'forbidden' } }, { ...check, cwd: '/tmp' }, { ...check, id: '../id' },
      { ...check, command: [] }, { ...check, command: [''] }, { ...check, command: ['node', '\0'] },
      { ...check, command: 'node source.mjs' }, { ...check, command: ['node', 'x'.repeat(32768)] },
      { ...check, timeoutSeconds: 0 }, { ...check, timeoutSeconds: 61 }, { ...check, timeoutSeconds: 1.5 }]
      .map((entry) => ({ ...config, checks: [entry] })),
  ]) assert.throws(() => validateChecks(bad));
});

test('source reads and literal searches use only frozen context with bounded output', async () => {
  const env = fixture({ 'source.mjs': 'first\n.* literal\nlast\n', 'empty.txt': '', 'long.txt': 'é'.repeat(20000),
    'many.txt': `${'match\n'.repeat(150)}` });
  const read = executeContextTool(call('source.read', { path: 'source.mjs', startLine: 2, endLine: 3 }), env);
  assert.equal(read.output.content, '.* literal\nlast');
  assert.equal(read.output.startLine, 2);
  assert.equal(read.output.endLine, 3);
  assert.equal(read.output.hash, digest('first\n.* literal\nlast\n'));
  assert.deepEqual(await executeTool(call('source.read', { path: 'source.mjs', startLine: 2, endLine: 3 }), env), read);
  const matches = executeContextTool(call('source.search', { query: '.*' }), env).output;
  assert.equal(matches.matches.length, 1);
  assert.equal(matches.matches[0].line, 2);
  assert.equal(matches.matches[0].path, 'source.mjs');
  const empty = executeContextTool(call('source.read', { path: 'empty.txt' }), env).output;
  assert.equal(empty.startLine, 0); assert.equal(empty.content, '');
  const long = executeContextTool(call('source.read', { path: 'long.txt' }), env).output;
  assert.equal(long.truncated, true); assert.equal(Buffer.byteLength(long.content), 16384);
  assert.equal(long.content.includes('\ufffd'), false);
  const many = executeContextTool(call('source.search', { query: 'match', path: 'many.txt' }), env).output;
  assert.equal(many.matches.length, 100); assert.equal(many.truncated, true);
  for (const invalid of [call('source.read', { path: '../source.mjs' }), call('source.read', { path: './source.mjs' }),
    call('source.read', { path: 'outside.mjs' }), call('source.read', { path: 'source.mjs', startLine: 0 }),
    call('source.read', { path: 'source.mjs', command: 'cat' }), call('source.search', { query: '' }),
    call('source.search', { query: 'line\nbreak' }), { ...call('source.read', { path: 'source.mjs' }), cwd: '/tmp' }]) {
    assert.throws(() => executeContextTool(invalid, env));
  }
  assert.throws(() => executeContextTool(call('source.read', { path: 'source.mjs' }),
    { ...env, input: { ...env.input, context: { ...env.input.context, revision: digest('stale') } } }));
  for (const badPath of ['.env', '.git/config', 'dir/auth.json', 'secret.key', '../outside', '/absolute', './alias', 'foo\\bar']) {
    const bad = fixture({ [badPath]: 'unsafe' });
    assert.throws(() => executeContextTool(call('source.search', { query: 'unsafe' }), bad));
  }
});

test('patch validation reuses explicit scope and hashes and never applies replacements', () => {
  const env = fixture(); env.input.task = { ...env.input.task, id: 'implement', role: 'developer' };
  const before = JSON.stringify(env.input.context);
  const change = { path: 'source.mjs', beforeHash: digest('export const value = 2;\n'), content: 'export const value = 3;\n' };
  const result = executeContextTool(call('patch.validate', { changes: [change] }), env);
  assert.deepEqual(result.output, { changes: [{ path: change.path, beforeHash: change.beforeHash, afterHash: digest(change.content) }], applied: false });
  assert.equal(JSON.stringify(env.input.context), before);
  for (const invalid of [{ ...change, beforeHash: digest('stale') }, { ...change, path: '../source.mjs' },
    { ...change, path: 'AGENTS.md' }, { ...change, content: 'export const value = 2;\n' }]) {
    assert.throws(() => executeContextTool(call('patch.validate', { changes: [invalid] }), env));
  }
  assert.throws(() => executeContextTool(call('patch.validate', { changes: [change] }),
    { ...env, input: { ...env.input, task: { ...env.input.task, role: 'code-reviewer' } } }));
  assert.throws(() => executeContextTool(call('patch.validate', { changes: [change] }),
    { ...env, config: { ...env.config, scope: { paths: ['outside.mjs'] } } }));
});

test('configured check uses candidate copy, exact argv, sanitized environment and cleans its workspace', async (t) => {
  const env = fixture();
  const root = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-tool-original-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.mjs'); writeFileSync(source, 'original checkout\n');
  env.input.task.inputs = { repositoryRoot: root };
  env.config.checks[0].command = [process.execPath, '-e', `
    const fs = require('node:fs');
    const before = fs.readFileSync('source.mjs', 'utf8');
    fs.writeFileSync('test-output.txt', 'permitted temporary test artifact');
    process.stdout.write(JSON.stringify({before, cwd:process.cwd(), env:process.env, files:fs.readdirSync('.')}));
  `];
  const result = await executeTool(checkCall, env);
  assert.equal(result.status, 'completed'); assert.equal(result.output.status, 'passed');
  assert.equal(result.output.exitCode, 0); assert.equal(result.output.timedOut, false);
  assert.equal(result.output.contextRevision, env.input.context.revision);
  assert.equal(result.output.candidateRevision, env.input.candidate.revision);
  assert.deepEqual(result.output.command, env.config.checks[0].command);
  const captured = JSON.parse(result.output.stdout);
  assert.equal(captured.before, 'export const value = 2;\n');
  assert.deepEqual(captured.files.sort(), ['AGENTS.md', 'source.mjs', 'test-output.txt']);
  assert.deepEqual(Object.keys(captured.env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR']);
  assert.equal(captured.env.HOME.startsWith(path.dirname(captured.cwd)), true);
  assert.equal(existsSync(captured.cwd), false); assert.equal(existsSync(captured.env.HOME), false);
  assert.equal(readFileSync(source, 'utf8'), 'original checkout\n');
  assert.equal(validateCheckResult(result, checkCall, env), result);
  await assert.rejects(executeTool(call('check.run', { id: 'unit', command: ['arbitrary'] }), env));
  await assert.rejects(executeTool(call('check.run', { id: 'unknown' }), env));
});

test('a zero-exit check cannot pass after changing, deleting, or linking scoped source inputs', async () => {
  const operations = [
    'fs.writeFileSync("lib/source.mjs", "modified source");',
    'fs.unlinkSync("lib/source.mjs");',
    'fs.unlinkSync("lib/source.mjs"); fs.symlinkSync("missing-target", "lib/source.mjs");',
    'fs.linkSync("lib/source.mjs", "another-link.mjs");',
    'fs.rmSync("lib", {recursive:true}); fs.mkdirSync("replacement"); fs.writeFileSync("replacement/source.mjs", "frozen source\\n"); fs.symlinkSync("replacement", "lib", "dir");',
    'fs.writeFileSync("AGENTS.md", "changed project instructions");',
  ];
  for (const operation of operations) {
    const env = fixture({ 'lib/source.mjs': 'frozen source\n', 'AGENTS.md': 'Preserve rules.\n' });
    env.config.checks[0].command = [process.execPath, '-e', `const fs=require('node:fs'); ${operation}`];
    const result = await executeTool(checkCall, env);
    assert.equal(result.output.exitCode, 0, operation);
    assert.equal(result.output.status, 'blocked', operation);
    assert.equal(result.status, 'blocked', operation);
    assert.match(result.output.reason, /changed its scoped source inputs/, operation);
    validateCheckResult(result, checkCall, env);
  }
});

test('check failures, missing executables, deadlines, cancellation and output limits never pass', async () => {
  const failure = fixture(); failure.config.checks[0].command = [process.execPath, '-e', 'process.stderr.write("failed");process.exit(7)'];
  const failed = await executeTool(checkCall, failure);
  assert.equal(failed.output.status, 'failed'); assert.equal(failed.output.exitCode, 7); assert.equal(failed.output.stderr, 'failed');
  validateCheckResult(failed, checkCall, failure);
  const missing = fixture(); missing.config.checks[0].command = ['agentic-commerce-nonexistent-executable'];
  const absent = await executeTool(checkCall, missing);
  assert.equal(absent.output.status, 'blocked'); assert.equal(absent.output.exitCode, null);
  validateCheckResult(absent, checkCall, missing);
  const sleeping = fixture(); sleeping.config.checks[0].command = [process.execPath, '-e', 'setInterval(()=>{},1000)'];
  const timed = await executeTool(checkCall, { ...sleeping, timeoutMs: 80 });
  assert.equal(timed.output.status, 'blocked'); assert.equal(timed.output.timedOut, true);
  validateCheckResult(timed, checkCall, sleeping);
  const controller = new AbortController();
  const pending = executeTool(checkCall, { ...sleeping, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const cancelled = await pending;
  assert.equal(cancelled.output.status, 'blocked'); assert.match(cancelled.output.reason, /cancelled/);
  assert.equal(cancelled.output.timedOut, false);
  validateCheckResult(cancelled, checkCall, sleeping);
  const alreadyCancelled = await executeTool(checkCall, { ...sleeping, signal: controller.signal });
  assert.equal(alreadyCancelled.output.status, 'blocked');
  const noisy = fixture(); noisy.config.checks[0].command = [process.execPath, '-e', 'process.stdout.write("é".repeat(40000))'];
  const overflow = await executeTool(checkCall, noisy);
  assert.equal(overflow.output.status, 'blocked'); assert.equal(overflow.output.outputTruncated, true);
  assert.ok(Buffer.byteLength(overflow.output.stdout) + Buffer.byteLength(overflow.output.stderr) <= 32768);
  validateCheckResult(overflow, checkCall, noisy);
});

test('deadline settles while a detached descendant keeps inherited output pipes open', { skip: process.platform === 'win32' }, async (t) => {
  const env = fixture();
  env.config.checks[0].command = [process.execPath, '-e', `
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},700)'],
      { detached:true, stdio:['ignore',1,2] });
    process.stdout.write(JSON.stringify({pid:child.pid,cwd:process.cwd()}));
    child.unref();
  `];
  let descendant;
  t.after(() => { if (descendant) try { process.kill(descendant, 'SIGKILL'); } catch { /* Already self-terminated. */ } });
  const started = Date.now();
  const result = await executeTool(checkCall, { ...env, timeoutMs: 50 });
  const elapsed = Date.now() - started;
  const captured = JSON.parse(result.output.stdout);
  descendant = captured.pid;
  assert.equal(Number.isInteger(descendant), true);
  assert.equal(result.output.status, 'blocked');
  assert.equal(result.output.timedOut, true);
  assert.ok(elapsed < 500, `Inherited pipes delayed a 50 ms deadline to ${elapsed} ms.`);
  assert.equal(existsSync(captured.cwd), false);
  validateCheckResult(result, checkCall, env);
});

test('saved check validation rejects stale commands/revisions and contradictory passed evidence', async () => {
  const env = fixture(); const result = await executeTool(checkCall, env);
  for (const replacement of [{ status: 'passed', exitCode: 5 }, { timedOut: true }, { outputTruncated: true },
    { reason: 'execution error' }, { contextRevision: digest('stale') }, { candidateRevision: digest('stale') },
    { command: ['different'] }, { id: 'different' }, { stdout: 'x'.repeat(32769) }, { unexpected: true }]) {
    assert.throws(() => validateCheckResult({ ...result, output: { ...result.output, ...replacement } }, checkCall, env));
  }
  assert.throws(() => validateCheckResult({ ...result, status: 'blocked' }, checkCall, env));
  assert.throws(() => validateCheckResult({ ...result, unexpected: true }, checkCall, env));
  assert.throws(() => validateCheckResult(result, checkCall, { ...env,
    input: { ...env.input, task: { ...env.input.task, id: 'reproduce' } } }));
});
