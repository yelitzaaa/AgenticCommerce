import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { collectContext } from './context.mjs';
import { requireValue } from './contracts.mjs';
import { stateDirectory } from './snapshot.mjs';
import { loadPlan } from './store.mjs';

const platforms = ['codex', 'copilot', 'claude'];
// Match the worker context exclusions before opening a selected source file.
const sensitive = /(^|\/)(\.git|\.codex|\.env(?:\..*)?|auth\.json|env\.php|credentials(?:\..*)?|secrets?)(\/|$)|\.(pem|key|p12|pfx)$/i;
const metadataLimit = 64 * 1024;
const git = (root, args) => execFileSync('git', ['-C', root, '--literal-pathspecs', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

export function projectRoot(directory = process.cwd()) {
  requireValue(typeof directory === 'string' && directory.length, 'Choose an existing Git checkout.');
  try {
    return realpathSync(git(directory, ['rev-parse', '--show-toplevel']).toString().trim());
  } catch {
    throw new Error('Choose an existing Git checkout; run commerce setup from that project.');
  }
}

function canonicalRoot(root) {
  const canonical = projectRoot(root);
  requireValue(realpathSync(root) === canonical, 'Project operations require the Git checkout root.');
  return canonical;
}

function scopeName(name) {
  requireValue(typeof name === 'string' && name.length > 0 && name === name.trim()
    && !path.posix.isAbsolute(name) && !path.win32.isAbsolute(name)
    && !/[\\\x00-\x1f\x7f*?\[\]{}]/.test(name)
    && !name.split('/').some((part) => !part || part === '.' || part === '..')
    && path.posix.normalize(name) === name,
  'Choose explicit relative files or folders without traversal, aliases, or globs.');
  requireValue(!sensitive.test(name), `Sensitive context path is excluded: ${name}`);
  return name;
}

function sourceStat(root, name) {
  let current = root;
  for (const component of name.split('/')) {
    current = path.join(current, component);
    requireValue(!lstatSync(current).isSymbolicLink(), `Symlinks are excluded from worker context: ${name}`);
  }
  return lstatSync(current);
}

function sourceProblem(root, name, included) {
  try {
    scopeName(name);
    requireValue(included.has(name), `Context file must be included in the Git snapshot: ${name}`);
    const stat = sourceStat(root, name);
    requireValue(stat.isFile(), `Select a regular source file: ${name}`);
    requireValue(stat.size <= metadataLimit, `Worker source context exceeds 64 KiB: ${name}`);
    const bytes = readFileSync(path.join(root, name));
    requireValue(!bytes.includes(0), `Binary context is not supported: ${name}`);
    requireValue(Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes), `Lossy UTF-8 context is not supported: ${name}`);
    return null;
  } catch (error) {
    return error.code === 'ENOENT' ? `Selected file no longer exists: ${name}` : error.message;
  }
}

export function expandScope(directory, entries, { filesOnly = false } = {}) {
  const root = canonicalRoot(directory);
  requireValue(Array.isArray(entries) && entries.length > 0, 'Choose at least one explicit source file or folder.');
  const included = new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString().split('\0').filter(Boolean));
  const paths = new Set();
  const exclusions = new Map();
  for (const entry of entries) {
    const name = scopeName(entry);
    let stat;
    try { stat = sourceStat(root, name); } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Selected path does not exist: ${name}`);
      throw error;
    }
    requireValue(!filesOnly || stat.isFile(), `Saved source path is no longer a file: ${name}; run commerce setup again.`);
    if (stat.isFile()) {
      const problem = sourceProblem(root, name, included);
      requireValue(!problem, problem);
      paths.add(name);
      continue;
    }
    requireValue(stat.isDirectory(), `Select a regular source file or folder: ${name}`);
    for (const candidate of [...included].filter((value) => value.startsWith(`${name}/`)).sort()) {
      const problem = sourceProblem(root, candidate, included);
      if (problem) exclusions.set(candidate, problem);
      else paths.add(candidate);
    }
    // Git collapses matching ignored directories; do not inspect dependency or credential contents.
    for (const record of git(root, ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '--ignored=matching', '--untracked-files=normal', '--ignore-submodules=all', '--no-renames', '-z', '--', name])
      .toString().split('\0').filter((value) => value.startsWith('!! '))) {
      exclusions.set(record.slice(3), 'Ignored by Git; excluded from the source snapshot.');
    }
  }
  const excluded = [...exclusions].sort(([a], [b]) => a.localeCompare(b)).map(([name, reason]) => ({ path: name, reason }));
  requireValue(paths.size > 0, `No eligible source files selected.${excluded.length ? ` Excluded: ${excluded.map(({ path: name }) => name).join(', ')}` : ''}`);
  const selected = [...paths].sort();
  // The collector remains authoritative for applicable AGENTS.md and the aggregate byte limit.
  const context = collectContext({ snapshot: { root }, config: { scope: { paths: selected } } });
  return { paths: selected, excluded, context };
}

function exactKeys(value, keys, message) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)), message);
}

function validateProject(profile, root) {
  exactKeys(profile, ['version', 'root', 'platform', 'paths'], 'Project setup has unsupported fields; run commerce setup again.');
  requireValue(profile.version === 1 && profile.root === root, 'Project setup belongs to a different Git checkout or version.');
  requireValue(platforms.includes(profile.platform), 'Supported AI platforms are codex, copilot, and claude.');
  requireValue(Array.isArray(profile.paths) && profile.paths.length > 0 && profile.paths.length <= 4096
    && new Set(profile.paths).size === profile.paths.length, 'Project setup requires unique explicit source files.');
  profile.paths.forEach(scopeName);
  return profile;
}

function safeMetadataPath(file) {
  const absolute = path.resolve(file);
  let current = path.parse(absolute).root;
  const parts = absolute.slice(current.length).split(path.sep);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat;
    try { stat = lstatSync(current); } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    requireValue(!stat.isSymbolicLink(), `Symlink project metadata is unsupported: ${current}`);
    if (index < parts.length - 1) requireValue(stat.isDirectory(), `Project metadata parent is not a directory: ${current}`);
  }
  return true;
}

function readMetadata(file, limit = metadataLimit) {
  if (!safeMetadataPath(file)) return null;
  const stat = lstatSync(file);
  requireValue(stat.isFile() && stat.size <= limit, 'Project metadata must be a bounded regular file.');
  const bytes = readFileSync(file);
  requireValue(!bytes.includes(0) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes), 'Project metadata must be UTF-8 JSON.');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Project metadata is not valid JSON.'); }
}

function writeMetadata(root, filename, value) {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  requireValue(Buffer.byteLength(body) <= metadataLimit, 'Project metadata exceeds 64 KiB; narrow the selected scope.');
  const directory = stateDirectory(root);
  safeMetadataPath(directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  requireValue(safeMetadataPath(directory) && lstatSync(directory).isDirectory(), 'Project metadata directory is unavailable.');
  const destination = path.join(directory, filename);
  if (safeMetadataPath(destination)) requireValue(lstatSync(destination).isFile(), 'Project metadata must be a regular file.');
  const pending = path.join(directory, `.pending-${filename}-${randomUUID()}`);
  try {
    writeFileSync(pending, body, { flag: 'wx', mode: 0o600 });
    safeMetadataPath(destination);
    renameSync(pending, destination);
  } finally {
    try { unlinkSync(pending); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

export function loadProject(directory) {
  const root = canonicalRoot(directory);
  const profile = readMetadata(path.join(stateDirectory(root), 'project.json'));
  requireValue(profile, 'Project is not set up; run commerce setup first.');
  return validateProject(profile, root);
}

export function saveProject(directory, settings) {
  const root = canonicalRoot(directory);
  exactKeys(settings, ['platform', 'paths'], 'Setup accepts only the AI platform and explicit source files.');
  const profile = validateProject({ version: 1, root, ...settings }, root);
  const expanded = expandScope(root, profile.paths, { filesOnly: true });
  requireValue(expanded.paths.length === profile.paths.length && expanded.paths.every((name) => profile.paths.includes(name)),
    'Saved setup must list explicit individual source files, not folders.');
  const saved = { ...profile, paths: expanded.paths };
  writeMetadata(root, 'project.json', saved);
  return saved;
}

function runDirectory(root, runId) {
  requireValue(typeof runId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId),
    'Choose a saved run identifier from this project.');
  const directory = path.join(stateDirectory(root), runId);
  requireValue(safeMetadataPath(directory) && lstatSync(directory).isDirectory(), 'The saved run directory is unavailable.');
  for (const filename of ['run.json', 'events.jsonl']) {
    const file = path.join(directory, filename);
    requireValue(safeMetadataPath(file) && lstatSync(file).isFile() && lstatSync(file).size <= 1024 * 1024,
      'Saved run metadata must be bounded regular files.');
  }
  const plan = loadPlan(directory);
  requireValue(plan.runId === runId && plan.snapshot?.root === root && path.dirname(directory) === stateDirectory(root),
    'The saved run does not belong to this project.');
  return realpathSync(directory);
}

export function resolveRun(directory, runId) {
  return runDirectory(canonicalRoot(directory), runId);
}

export function saveLatestRun(directory, runId) {
  const root = canonicalRoot(directory);
  const saved = runDirectory(root, runId);
  writeMetadata(root, 'latest.json', { version: 1, root, runId });
  return saved;
}

export function latestRun(directory) {
  const root = canonicalRoot(directory);
  const pointer = readMetadata(path.join(stateDirectory(root), 'latest.json'), 2048);
  if (!pointer) return null;
  exactKeys(pointer, ['version', 'root', 'runId'], 'Latest run metadata has unsupported fields.');
  requireValue(pointer.version === 1 && pointer.root === root, 'Latest run belongs to a different Git checkout or version.');
  return runDirectory(root, pointer.runId);
}
