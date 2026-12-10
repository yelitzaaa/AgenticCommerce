import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';

export function validateChanges(changes, { paths, context }) {
  requireValue(Array.isArray(changes) && changes.length <= paths.length, 'Invalid replacement list.');
  const allowed = new Set(paths.map((name) => path.posix.normalize(name)));
  const seen = new Set();
  for (const change of changes) {
    requireValue(change && typeof change === 'object' && !Array.isArray(change)
      && Object.keys(change).length === 3 && ['path', 'beforeHash', 'content'].every((key) => Object.hasOwn(change, key)),
    'A replacement requires exactly path, beforeHash, and content.');
    const name = change.path;
    requireValue(typeof name === 'string' && name.length && path.posix.normalize(name) === name
      && !path.posix.isAbsolute(name) && !name.includes('\\') && !name.includes('\0')
      && !name.split('/').includes('..') && !name.split('/').includes('.git') && allowed.has(name),
    'Replacement path must be a canonical explicitly scoped file.');
    requireValue(path.posix.basename(name).toLowerCase() !== 'agents.md', 'Project instruction files cannot be replaced.');
    requireValue(!seen.has(name), 'Duplicate replacement path.');
    seen.add(name);
    const original = context.files.find((file) => file.path === name);
    requireValue(original && digest(original.content) === original.hash && change.beforeHash === original.hash,
      'Replacement does not match its frozen original file hash.');
    requireValue(typeof change.content === 'string' && !change.content.includes('\0')
      && Buffer.from(change.content, 'utf8').toString('utf8') === change.content, 'Replacement must be lossless UTF-8 text without NUL.');
    requireValue(digest(change.content) !== original.hash, 'No-op replacements are not accepted.');
  }
  const replacements = new Map(changes.map((change) => [change.path, change.content]));
  const bytes = context.files.reduce((sum, file) => sum + Buffer.byteLength(replacements.get(file.path) ?? file.content), 0);
  requireValue(bytes <= 64 * 1024, 'Candidate source context exceeds 64 KiB; narrow the file scope.');
  return changes;
}

export function candidateRevision(candidate) {
  return digest(JSON.stringify({ baseSnapshot: candidate.baseSnapshot, baseContextRevision: candidate.baseContextRevision,
    context: candidate.context, changes: candidate.changes }));
}

function quotedPath(name) {
  // Git's quoted paths use octal UTF-8 bytes, including for control characters.
  return `"${[...Buffer.from(name)].map((byte) => byte >= 32 && byte < 127 && byte !== 34 && byte !== 92
    ? String.fromCharCode(byte) : `\\${byte.toString(8).padStart(3, '0')}`).join('')}"`;
}

function linesOf(content) {
  if (!content) return [];
  const lines = content.split('\n');
  if (content.endsWith('\n')) lines.pop();
  return lines;
}

function patchFor(name, before, after) {
  const oldLines = linesOf(before), newLines = linesOf(after);
  const a = quotedPath(`a/${name}`), b = quotedPath(`b/${name}`);
  const body = (lines, content, prefix) => lines.map((line, index) => `${prefix}${line}\n${index === lines.length - 1
    && !content.endsWith('\n') ? '\\ No newline at end of file\n' : ''}`).join('');
  return `diff --git ${a} ${b}\n--- ${a}\n+++ ${b}\n@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@\n`
    + body(oldLines, before, '-') + body(newLines, after, '+');
}

export function candidatePatch(candidate) {
  return candidate.changes.map((change) => patchFor(change.path, change.before,
    candidate.context.files.find((file) => file.path === change.path).content)).join('');
}

export function createCandidate(plan, context, changes, previous = null) {
  requireValue(['feature', 'fix'].includes(plan.config.workflow) && plan.config.authorization.applicationChanges,
    'Candidate proposals require an authorized feature or fix workflow.');
  if (previous) {
    requireValue(previous.revision === candidateRevision(previous) && previous.baseSnapshot === plan.snapshot.identity
      && previous.baseContextRevision === context.revision, 'Previous candidate does not match the original snapshot.');
    validateChanges(changes, { paths: plan.config.scope.writePaths ?? plan.config.scope.paths, context: previous.context });
    const replacements = new Map(changes.map((change) => [change.path, change.content]));
    changes = context.files.flatMap((file) => {
      const content = replacements.get(file.path) ?? previous.context.files.find((entry) => entry.path === file.path).content;
      return digest(content) === file.hash ? [] : [{ path: file.path, beforeHash: file.hash, content }];
    });
  }
  validateChanges(changes, { paths: plan.config.scope.writePaths ?? plan.config.scope.paths, context });
  requireValue(changes.length > 0, 'A candidate requires at least one replacement.');
  const replacements = new Map(changes.map((change) => [change.path, change]));
  const files = context.files.map((file) => {
    const replacement = replacements.get(file.path);
    if (!replacement) return { ...file };
    const content = replacement.content;
    return { ...file, content, hash: digest(content), lines: linesOf(content).length };
  });
  const candidate = {
    baseSnapshot: plan.snapshot.identity, baseContextRevision: context.revision,
    context: { ...context, files, revision: digest(JSON.stringify(files)) },
    changes: [...changes].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map((change) => ({
      path: change.path, beforeHash: change.beforeHash, afterHash: digest(change.content),
      before: context.files.find((file) => file.path === change.path).content,
    })),
  };
  return { ...candidate, revision: candidateRevision(candidate), patch: candidatePatch(candidate) };
}
