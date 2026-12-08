import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const digest = (value) => createHash('sha256').update(value).digest('hex');
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

export function snapshotRepository(directory, { replacementHashes = new Map() } = {}) {
  const root = realpathSync(git(directory, ['rev-parse', '--show-toplevel']).toString().trim());
  let baseRevision = null;
  try { baseRevision = git(root, ['rev-parse', '--verify', 'HEAD']).toString().trim(); } catch { /* Unborn repository. */ }
  const index = git(root, ['ls-files', '--stage', '-z']);
  const names = [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString().split('\0').filter(Boolean))].sort();
  const files = names.map((name) => {
    const absolute = path.join(root, name);
    let stat;
    try { stat = lstatSync(absolute); } catch (error) {
      if (error.code === 'ENOENT') return [name, 'deleted'];
      throw error;
    }
    if (stat.isSymbolicLink()) return [name, 'symlink', digest(readlinkSync(absolute))];
    if (!stat.isFile()) throw new Error(`Snapshot requires regular files or symlinks; submodules are not supported: ${name}`);
    // Refuse paths whose parent symlink would read outside the declared repository.
    const relative = path.relative(root, realpathSync(absolute));
    if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`File escapes repository: ${name}`);
    return [name, stat.mode & 0o777, replacementHashes.get(name) ?? digest(readFileSync(absolute))];
  });
  return {
    root,
    baseRevision,
    identity: digest(JSON.stringify({ root, baseRevision, index: digest(index), files })),
    fileCount: files.length,
  };
}

export function stateDirectory(root) {
  return path.resolve(root, git(root, ['rev-parse', '--git-path', 'agentic-commerce']).toString().trim());
}
