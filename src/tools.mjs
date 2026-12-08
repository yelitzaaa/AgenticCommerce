import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateChanges } from './candidate.mjs';
import { digest } from './snapshot.mjs';

const MAX_CONTEXT = 64 * 1024;
const MAX_OUTPUT = 32 * 1024;
const sensitive = /(^|\/)(\.git|\.codex|\.env(?:\..*)?|auth\.json|env\.php|credentials(?:\..*)?|secrets?)(\/|$)|\.(pem|key|p12|pfx)$/i;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };
const objectKeys = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value)
  && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => [...required, ...optional].includes(key));
const canonicalPath = (name) => typeof name === 'string' && name.length > 0 && name !== '.'
  && path.posix.normalize(name) === name && !path.posix.isAbsolute(name) && !name.includes('\\')
  && !name.includes('\0') && !name.endsWith('/') && !name.split('/').includes('..') && !sensitive.test(name);

const definitions = [
  { name: 'source.read', description: 'Read a bounded line range from an explicitly supplied frozen source file; no host filesystem access.',
    parameters: { type: 'object', additionalProperties: false, required: ['path'], properties: {
      path: { type: 'string' }, startLine: { type: 'integer', minimum: 1 }, endLine: { type: 'integer', minimum: 1 },
    } } },
  { name: 'source.search', description: 'Find a literal string in the supplied frozen source files; no regular expressions or host discovery.',
    parameters: { type: 'object', additionalProperties: false, required: ['query'], properties: {
      query: { type: 'string', minLength: 1, maxLength: 256 }, path: { type: 'string' },
    } } },
  { name: 'patch.validate', description: 'Validate proposed complete replacements against explicit scope and frozen hashes without writing files.',
    parameters: { type: 'object', additionalProperties: false, required: ['changes'], properties: {
      changes: { type: 'array', items: { type: 'object', additionalProperties: false,
        required: ['path', 'beforeHash', 'content'], properties: {
          path: { type: 'string' }, beforeHash: { type: 'string' }, content: { type: 'string' },
        } } },
    } } },
  { name: 'check.run', description: 'Run one explicitly authorized configured check by id in a fresh scoped source copy; argv, environment, and cwd cannot be selected by the model.',
    parameters: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } } },
];

export function toolCatalog() { return structuredClone(definitions); }

export function taskTools(plan, task) {
  const config = plan.config;
  const actions = task.scope?.actions ?? task.actions ?? [];
  const names = ['source.read', 'source.search'];
  if (task.id === 'implement' && task.role === 'developer' && ['feature', 'fix'].includes(config.workflow)
    && config.authorization?.applicationChanges) names.push('patch.validate');
  if (['feature', 'fix'].includes(config.workflow) && task.id === 'validate' && task.role === 'qa'
    && actions.includes('test.execute') && config.authorization?.testExecution
    && Array.isArray(config.checks) && config.checks.length) names.push('check.run');
  return toolCatalog().filter((definition) => names.includes(definition.name));
}

export function validateChecks(config) {
  if (config.checks === undefined) return config;
  requireValue(['feature', 'fix'].includes(config.workflow), 'Configured checks require a feature or fix workflow with a validation stage.');
  requireValue(config.authorization?.testExecution === true, 'Configured checks require explicit test-execution authorization.');
  requireValue(Array.isArray(config.checks) && config.checks.length <= 3, 'Checks must be an array of at most 3 explicitly configured commands.');
  const seen = new Set();
  for (const check of config.checks) {
    requireValue(objectKeys(check, ['id', 'command'], ['timeoutSeconds']), 'A check requires exactly id, command, and optional timeoutSeconds.');
    requireValue(typeof check.id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(check.id)
      && !seen.has(check.id), 'Check ids must be unique bounded identifiers.');
    seen.add(check.id);
    requireValue(Array.isArray(check.command) && check.command.length > 0 && check.command.length <= 64
      && check.command.every((argument) => typeof argument === 'string' && !argument.includes('\0')
        && Buffer.from(argument, 'utf8').toString('utf8') === argument)
      && check.command[0].trim().length > 0 && Buffer.byteLength(JSON.stringify(check.command)) <= MAX_OUTPUT,
    'A check command must be a bounded nonempty argv array without NUL bytes.');
    requireValue(check.timeoutSeconds === undefined || (Number.isInteger(check.timeoutSeconds)
      && check.timeoutSeconds >= 1 && check.timeoutSeconds <= 60), 'Check timeoutSeconds must be an integer from 1 to 60.');
  }
  return config;
}

function contextFiles(input) {
  const context = input?.context;
  requireValue(Array.isArray(context?.files) && context.files.length <= 256, 'Tools require a bounded frozen source context.');
  const seen = new Set();
  let bytes = 0;
  for (const file of context.files) {
    requireValue(canonicalPath(file?.path) && !seen.has(file.path), 'Tool source paths must be canonical, nonsensitive, and unique.');
    seen.add(file.path);
    requireValue(typeof file.content === 'string' && !file.content.includes('\0')
      && Buffer.from(file.content, 'utf8').toString('utf8') === file.content && digest(file.content) === file.hash,
    'Tool context must contain lossless UTF-8 text with exact frozen hashes.');
    const lines = file.content ? file.content.replace(/\n$/, '').split('\n').length : 0;
    requireValue(file.lines === lines, 'Tool context line counts do not match source contents.');
    bytes += Buffer.byteLength(file.content);
  }
  requireValue(bytes <= MAX_CONTEXT && context.revision === digest(JSON.stringify(context.files)), 'Tool source context is oversized or its revision changed.');
  return context.files;
}

function utf8Prefix(content, limit) {
  const bytes = Buffer.from(content);
  if (bytes.length <= limit) return content;
  let end = limit;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

function selectedSource(files, name) {
  requireValue(canonicalPath(name), 'Source path must be canonical and nonsensitive.');
  const file = files.find((entry) => entry.path === name);
  requireValue(file, 'Source path is outside supplied context.');
  return file;
}

function readSource(args, files) {
  requireValue(objectKeys(args, ['path'], ['startLine', 'endLine']), 'source.read requires path and optional startLine/endLine.');
  const file = selectedSource(files, args.path);
  const startLine = args.startLine ?? 1;
  const endLine = args.endLine ?? Math.min(file.lines || 1, startLine + 199);
  requireValue(Number.isSafeInteger(startLine) && startLine >= 1 && (file.lines === 0 ? startLine === 1 : startLine <= file.lines)
    && Number.isSafeInteger(endLine) && endLine >= startLine && endLine <= Math.max(1, file.lines), 'Requested source line range is invalid.');
  const allLines = file.content ? file.content.replace(/\n$/, '').split('\n') : [];
  const lastLine = Math.min(endLine, startLine + 199);
  const selected = allLines.slice(startLine - 1, lastLine).join('\n');
  const content = utf8Prefix(selected, 16 * 1024);
  return { path: file.path, hash: file.hash, startLine: file.lines ? startLine : 0, endLine: file.lines ? lastLine : 0,
    content, truncated: lastLine < endLine || content !== selected };
}

function searchSource(args, files) {
  requireValue(objectKeys(args, ['query'], ['path']) && typeof args.query === 'string'
    && args.query.length > 0 && args.query.length <= 256 && !args.query.includes('\0') && !args.query.includes('\n'),
  'source.search requires a nonempty bounded single-line literal query and optional path.');
  const sources = args.path === undefined ? files : [selectedSource(files, args.path)];
  const matches = [];
  let bytes = 0;
  for (const file of sources) {
    const lines = file.content ? file.content.replace(/\n$/, '').split('\n') : [];
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].includes(args.query)) continue;
      const match = { path: file.path, line: index + 1, hash: file.hash, text: utf8Prefix(lines[index], 1024) };
      const size = Buffer.byteLength(JSON.stringify(match));
      if (matches.length === 100 || bytes + size > 16 * 1024) return { matches, truncated: true };
      matches.push(match); bytes += size;
    }
  }
  return { matches, truncated: false };
}

function unchangedSource(workspace, files) {
  requireValue(lstatSync(workspace).isDirectory(), 'Scoped workspace was replaced.');
  for (const file of files) {
    let current = workspace;
    const components = file.path.split('/');
    for (const component of components.slice(0, -1)) {
      current = path.join(current, component);
      requireValue(lstatSync(current).isDirectory(), `Scoped source parent changed: ${file.path}`);
    }
    const target = path.join(current, components.at(-1));
    const stat = lstatSync(target);
    requireValue(stat.isFile() && stat.nlink === 1 && stat.size === Buffer.byteLength(file.content)
      && digest(readFileSync(target)) === file.hash, `Scoped source changed, disappeared, or became linked: ${file.path}`);
  }
}

async function runCheck(check, input, { timeoutMs, signal }) {
  const command = [...check.command];
  const evidence = { id: check.id, command, contextRevision: input.context.revision,
    candidateRevision: input.candidate?.revision ?? null, status: 'blocked', exitCode: null,
    stdout: '', stderr: '', timedOut: false, outputTruncated: false };
  if (signal?.aborted) return { ...evidence, reason: 'Check was cancelled before execution.' };
  const deadline = Math.min(60000, (check.timeoutSeconds ?? 60) * 1000, timeoutMs ?? 60000);
  requireValue(Number.isFinite(deadline) && deadline > 0, 'Check deadline must be positive.');
  const started = Date.now();
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'agentic-commerce-check-'));
  try {
    const workspace = path.join(temporary, 'workspace');
    const home = path.join(temporary, 'home');
    const scratch = path.join(temporary, 'tmp');
    for (const directory of [workspace, home, scratch]) mkdirSync(directory, { mode: 0o700 });
    for (const file of input.context.files) {
      const target = path.join(workspace, file.path);
      mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.content, { flag: 'wx', mode: 0o600 });
    }
    // This is an isolated source copy, not an OS security sandbox. Explicitly configured
    // commands and the source they execute are trusted code with this user's host access.
    // No credentials, project environment, dependencies, or Warden runtime are imported.
    const remaining = deadline - (Date.now() - started);
    if (remaining <= 0) return { ...evidence, timedOut: true, reason: 'Check exceeded its deadline while preparing scoped source.' };
    if (signal?.aborted) return { ...evidence, reason: 'Check was cancelled while preparing scoped source.' };
    const result = await new Promise((resolve) => {
      const child = spawn(command[0], command.slice(1), { cwd: workspace, shell: false,
        detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', HOME: home, TMPDIR: scratch } });
      const chunks = { stdout: [], stderr: [] };
      const handlers = {};
      let bytes = 0, reason, error, termination, timer, settled = false;
      const kill = (type) => {
        if (!child.pid) return;
        try { if (process.platform === 'win32') child.kill(type); else process.kill(-child.pid, type); } catch { /* Process already exited. */ }
      };
      const finish = (exitCode, exitSignal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearTimeout(termination);
        kill('SIGKILL'); // Stop ordinary descendants; detached processes are outside this group.
        signal?.removeEventListener('abort', abort);
        child.removeListener('error', onError);
        child.removeListener('close', finish);
        for (const stream of ['stdout', 'stderr']) {
          child[stream].removeListener('data', handlers[stream]);
          child[stream].destroy(); // An escaped descendant must not keep our completion waiting on its pipes.
          const captured = Buffer.concat(chunks[stream]);
          evidence[stream] = utf8Prefix(captured.toString('utf8'), captured.length);
        }
        child.unref();
        evidence.exitCode = error ? null : exitCode;
        if (error || reason || exitSignal) resolve({ ...evidence, reason: utf8Prefix(reason ?? error?.message ?? `Check exited with signal ${exitSignal}.`, 1024) });
        else resolve({ ...evidence, status: exitCode === 0 ? 'passed' : 'failed' });
      };
      const stop = (message) => {
        if (settled) return;
        reason ??= message;
        kill('SIGTERM');
        // ChildProcess 'close' waits for inherited pipes, including escaped descendants.
        // Settle independently after a bounded grace period instead of waiting indefinitely.
        termination ??= setTimeout(() => finish(child.exitCode, child.signalCode), 100);
      };
      const abort = () => stop('Check was cancelled.');
      const onError = (value) => { error = value; stop(value.message); };
      for (const stream of ['stdout', 'stderr']) {
        handlers[stream] = (chunk) => {
          if (settled || evidence.outputTruncated) return;
          const available = MAX_OUTPUT - bytes;
          chunks[stream].push(chunk.subarray(0, Math.max(0, available)));
          bytes += Math.min(chunk.length, available);
          if (chunk.length > available) { evidence.outputTruncated = true; stop('Check output exceeded 32 KiB.'); }
        };
        child[stream].on('data', handlers[stream]);
      }
      child.on('error', onError);
      child.on('close', finish);
      timer = setTimeout(() => { evidence.timedOut = true; stop('Check exceeded its deadline.'); }, remaining);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    try { unchangedSource(workspace, input.context.files); }
    catch (error) {
      return { ...result, status: 'blocked', reason: utf8Prefix(`Check changed its scoped source inputs: ${error.message}`, 1024) };
    }
    return result;
  } catch (error) {
    return { ...evidence, reason: utf8Prefix(`Check could not execute: ${error.message}`, 1024) };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function validateCall(call, input, config) {
  requireValue(objectKeys(call, ['name', 'arguments']) && typeof call.name === 'string', 'A tool call requires exactly name and arguments.');
  requireValue(input?.task && config, 'Tool execution requires an explicit task and request configuration.');
  requireValue(taskTools({ config }, input.task).some((tool) => tool.name === call.name), 'Tool is unavailable for this task and authorization.');
  return contextFiles(input);
}

export function executeContextTool(call, { input, config } = {}) {
  const files = validateCall(call, input, config);
  let output;
  switch (call.name) {
    case 'source.read': output = readSource(call.arguments, files); break;
    case 'source.search': output = searchSource(call.arguments, files); break;
    case 'patch.validate': {
      requireValue(objectKeys(call.arguments, ['changes']), 'patch.validate requires exactly changes.');
      const paths = (input.task.scope.writePaths ?? input.task.scope.paths)
        .filter((name) => (config.scope.writePaths ?? config.scope.paths).includes(name));
      validateChanges(call.arguments.changes, { paths, context: input.context });
      output = { changes: call.arguments.changes.map((change) => ({ path: change.path,
        beforeHash: change.beforeHash, afterHash: digest(change.content) })), applied: false };
      break;
    }
    default: throw new Error('This tool requires asynchronous execution.');
  }
  return { name: call.name, status: 'completed', output };
}

function configuredCheck(call, input, config) {
  validateCall(call, input, config);
  requireValue(call.name === 'check.run' && objectKeys(call.arguments, ['id']) && typeof call.arguments.id === 'string',
    'check.run requires exactly a configured check id.');
  validateChecks(config);
  const check = config.checks.find((entry) => entry.id === call.arguments.id);
  requireValue(check, 'Check id is not explicitly configured.');
  return check;
}

export async function executeTool(call, { input, config, timeoutMs, signal } = {}) {
  if (call?.name !== 'check.run') return executeContextTool(call, { input, config });
  const check = configuredCheck(call, input, config);
  const output = await runCheck(check, input, { timeoutMs, signal });
  return { name: call.name, status: output.status === 'blocked' ? 'blocked' : 'completed', output };
}

// This validates saved evidence consistency; local run records are not tamperproof.
export function validateCheckResult(result, call, { input, config } = {}) {
  const check = configuredCheck(call, input, config);
  const output = result?.output;
  requireValue(objectKeys(result, ['name', 'status', 'output']) && result.name === 'check.run'
    && objectKeys(output, ['id', 'command', 'contextRevision', 'candidateRevision', 'status', 'exitCode',
      'stdout', 'stderr', 'timedOut', 'outputTruncated'], ['reason']), 'Saved check result has an invalid shape.');
  requireValue(output.id === check.id && JSON.stringify(output.command) === JSON.stringify(check.command)
    && output.contextRevision === input.context.revision && output.candidateRevision === (input.candidate?.revision ?? null),
  'Saved check result does not match its configured command and exact source revisions.');
  requireValue(['passed', 'failed', 'blocked'].includes(output.status)
    && result.status === (output.status === 'blocked' ? 'blocked' : 'completed')
    && typeof output.timedOut === 'boolean' && typeof output.outputTruncated === 'boolean'
    && (output.exitCode === null || (Number.isSafeInteger(output.exitCode) && output.exitCode >= 0 && output.exitCode <= 0xffffffff))
    && typeof output.stdout === 'string' && typeof output.stderr === 'string'
    && Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr) <= MAX_OUTPUT,
  'Saved check result has invalid status or process output.');
  if (output.status === 'blocked') requireValue(typeof output.reason === 'string' && output.reason.trim()
    && Buffer.byteLength(output.reason) <= 1024, 'A blocked check requires a bounded reason.');
  else requireValue(!Object.hasOwn(output, 'reason') && !output.timedOut && !output.outputTruncated
    && (output.status === 'passed' ? output.exitCode === 0 : output.exitCode !== null && output.exitCode !== 0),
  'Passed/failed check evidence contradicts its exit code, timeout, or output limits.');
  return result;
}
