import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';

const sensitive = /(^|\/)(\.git|\.codex|\.env(?:\..*)?|auth\.json|env\.php|credentials(?:\..*)?|secrets?)(\/|$)|\.(pem|key|p12|pfx)$/i;

export function collectContext(plan) {
  const root = plan.snapshot.root;
  const included = new Set(execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString().split('\0').filter(Boolean));
  const names = new Set(plan.config.scope.paths.map((name) => path.posix.normalize(name)));
  // Include applicable project constraints explicitly; the worker cannot discover ambient rules.
  for (const name of [...names]) {
    for (let directory = path.posix.dirname(name); ; directory = path.posix.dirname(directory)) {
      const rules = directory === '.' ? 'AGENTS.md' : `${directory}/AGENTS.md`;
      if (existsSync(path.join(root, rules))) names.add(rules);
      if (directory === '.') break;
    }
  }
  let totalBytes = 0;
  const files = [...names].sort().map((name) => {
    requireValue(!sensitive.test(name), `Sensitive context path is excluded: ${name}`);
    requireValue(included.has(name), `Context file must be included in the Git snapshot: ${name}`);
    let current = root;
    for (const component of name.split('/')) {
      current = path.join(current, component);
      requireValue(!lstatSync(current).isSymbolicLink(), `Symlinks are excluded from worker context: ${name}`);
    }
    const stat = lstatSync(current);
    requireValue(stat.isFile(), `Execution scope must list individual files, not directories: ${name}`);
    totalBytes += stat.size;
    requireValue(totalBytes <= 64 * 1024, 'Worker source context exceeds 64 KiB; narrow the file scope.');
    const bytes = readFileSync(current);
    requireValue(!bytes.includes(0), `Binary context is not supported: ${name}`);
    const content = bytes.toString('utf8');
    requireValue(Buffer.from(content, 'utf8').equals(bytes), `Lossy UTF-8 context is not supported: ${name}`);
    return { path: name, hash: digest(bytes), lines: content ? content.replace(/\n$/, '').split('\n').length : 0, content };
  });
  return { files, revision: digest(JSON.stringify(files)), limitations: ['Only the supplied files are available; the full project runtime is not included.'] };
}
