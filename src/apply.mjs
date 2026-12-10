import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fchmodSync, fchownSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createCandidate } from './candidate.mjs';
import { collectContext } from './context.mjs';
import { requireValue } from './contracts.mjs';
import { createPlan } from './planner.mjs';
import { digest, snapshotRepository, stateDirectory } from './snapshot.mjs';
import { loadApplication, loadExecution, loadPlan } from './store.mjs';
import { replayTaskSession } from './tool-session.mjs';
import { attemptPrefix, candidatePrefix, candidateState, executionTask, qualityGate, qualityOutcome, qualityPrefix } from './rework.mjs';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const protectedPath = /(^|\/)(\.github|\.agents|\.codex|\.copilot|\.magento|\.platform|\.upsun|\.env(?:\..*)?|migrations?|setup|deploy|infrastructure|terraform)(\/|$)|(^|\/)app\/etc(\/|$)|(^|\/)(\.(magento|platform|upsun)\.app\.ya?ml|AGENTS\.md|package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|composer\.(json|lock)|db_schema(?:_whitelist)?\.(xml|json)|Dockerfile(?:\..*)?|docker-compose(?:[.-].*)?\.ya?ml|wrangler\.(jsonc?|toml))$|\.(prisma|sql|pem|key|p12|pfx)$/i;

export function loadVerifiedProposal(directory) {
  directory = realpathSync(directory);
  const plan = loadPlan(directory);
  requireValue(plan.snapshot && /^[a-f0-9-]{36}$/.test(plan.runId)
    && directory === realpathSync(path.join(stateDirectory(plan.snapshot.root), plan.runId)), 'Application requires the original saved run location.');
  requireValue(['feature', 'fix'].includes(plan.config.workflow) && plan.config.authorization.applicationChanges
    && plan.config.scope.environment === 'local', 'Only authorized local feature/fix candidates can be applied.');
  const canonical = createPlan(plan.config, plan.snapshot);
  const expectedTasks = canonical.tasks.map((task) => ({ ...task, runId: plan.runId, taskId: `${plan.runId}/${task.id}` }));
  requireValue(equal(plan.tasks, expectedTasks) && equal(plan.waves, canonical.waves)
    && plan.platform === canonical.platform && plan.client === plan.platform && plan.domain === canonical.domain
    && plan.requestRevision === canonical.requestRevision && equal(plan.domainProfile, canonical.domainProfile)
    && equal(plan.executionContract, canonical.executionContract)
    && equal(plan.integrationContract, canonical.integrationContract)
    && equal(plan.budget, canonical.budget), 'Saved workflow contracts changed; generate a fresh run.');
  const execution = loadExecution(directory, plan);
  requireValue(execution?.executionStatus === 'completed' && execution.candidate?.status === 'proposed'
    && execution.platform === plan.platform && execution.domain === plan.domain
    && ['limited', 'findings'].includes(execution.qualityOutcome)
    && execution.capabilities?.mode === 'context-only' && Array.isArray(execution.capabilities.tools) && execution.capabilities.tools.length === 0,
  'Application requires a completed, bounded candidate run.');
  const root = path.join(directory, 'execution');
  const context = readJson(path.join(root, 'context.json'));
  requireValue(context.revision === execution.contextRevision && context.revision === digest(JSON.stringify(context.files)), 'Saved source context changed.');
  const results = [];
  const manifest = [];
  const usageTotals = { reportedTasks: 0, inputTokens: 0, outputTokens: 0 };
  let candidate;
  const initialRoute = plan.waves.flat();
  const candidateStages = initialRoute.slice(initialRoute.indexOf('implement'));
  const order = initialRoute.map((id) => ({ id, attempt: 1 }));
  const candidates = [], qualityHistory = [], toolCalls = new Map();
  let quality, candidateChecks = [];
  let usedDispatches = 0;
  for (const [index, { id, attempt }] of order.entries()) {
    const task = executionTask(plan.tasks.find((entry) => entry.id === id), attempt, quality);
    const prefix = attemptPrefix(id, attempt);
    if (id === 'implement') candidateChecks = [];
    const accepted = execution.tasks[index];
    requireValue(accepted && accepted.id === id && accepted.taskId === task.taskId && accepted.attempt === attempt,
      'The saved workflow has missing, reordered, or inconsistent task attempts.');
    const replay = replayTaskSession({ plan, task, context: candidate?.context ?? context, results, candidate, accepted,
      read: (name) => readJson(path.join(root, name)), usedDispatches, usedToolCalls: toolCalls.get(id) ?? 0 });
    const { input, result } = replay;
    usedDispatches += replay.dispatches;
    toolCalls.set(id, (toolCalls.get(id) ?? 0) + replay.toolCalls);
    if (id === 'validate') candidateChecks = replay.checks;
    requireValue(equal(readJson(path.join(root, `${prefix}.input.json`)), input)
      && accepted.id === id && accepted.taskId === task.taskId && accepted.executionStatus === 'completed'
      && accepted.inputRevision === input.inputRevision, 'Saved task inputs or execution order changed.');
    const saved = readJson(path.join(root, `${prefix}.result.json`));
    requireValue(saved.stage === id && accepted.resultRevision === digest(JSON.stringify(saved)), 'Saved task result changed.');
    const { stage, usage, ...body } = saved;
    requireValue(equal(body, result) && equal(usage, replay.usage) && equal(accepted.usage, replay.usage)
      && accepted.checkStatus === (replay.checks.length ? replay.checks.some((record) => record.output.output.status !== 'passed') ? 'failed' : 'passed' : 'not-run'),
    'Saved final result, check status, or tool-turn usage changed.');
    requireValue(result.outcome !== 'blocked' && accepted.outcome === result.outcome
      && replay.checks.every((record) => record.output.output.status !== 'blocked'),
      'A blocked or inconsistent task cannot authorize application.');
    if (id === 'implement') {
      candidate = createCandidate(plan, context, result.changes, candidate);
      requireValue(!candidates.some((entry) => entry.revision === candidate.revision), 'Rework repeated an earlier candidate.');
      requireValue(equal(readJson(path.join(root, `${candidatePrefix(attempt)}.json`)), (({ patch, ...record }) => record)(candidate))
        && readFileSync(path.join(root, `${candidatePrefix(attempt)}.patch`), 'utf8') === candidate.patch,
      'Candidate does not match its validated implementation attempt.');
      candidates.push(candidateState(candidate, root, attempt));
    }
    for (const output of result.artifacts) manifest.push({ id: `${prefix}/${output.type}`, type: output.type,
      revision: digest(JSON.stringify(output)), owner: task.taskId });
    usageTotals.reportedTasks += replay.reportedTurns;
    usageTotals.inputTokens += replay.inputTokens;
    usageTotals.outputTokens += replay.outputTokens;
    results.push(saved);
    if (id === candidateStages.at(-1)) {
      quality = qualityGate(plan, attempt, candidate, results, candidateChecks, quality);
      requireValue(equal(readJson(path.join(root, `${qualityPrefix(attempt)}.json`)), quality), 'Saved candidate acceptance gate changed.');
      qualityHistory.push(quality);
      if (quality.retryable && attempt <= plan.budget.maxReworkRounds) {
        order.push(...candidateStages.map((stage) => ({ id: stage, attempt: attempt + 1 })));
      } else requireValue(quality.status === 'ready', 'Candidate implementation, review, QA, security, checks, and acceptance coverage must have no unresolved findings.');
    }
  }
  requireValue(execution.tasks.length === order.length, 'The saved workflow has extra task executions.');
  requireValue(equal(execution.budget, { ...plan.budget, usedTaskDispatches: usedDispatches })
    && execution.qualityOutcome === qualityOutcome(results, quality)
    && equal(execution.artifacts, manifest) && equal(execution.usage, usageTotals), 'Saved quality, artifact manifest, or usage totals changed.');
  requireValue(candidate && equal(execution.candidates, candidates) && equal(execution.candidate, candidates.at(-1))
    && equal(execution.qualityHistory, qualityHistory) && equal(execution.quality, quality), 'Saved candidate history or final acceptance changed.');
  return { directory, plan, execution, context, candidate };
}

function targetState(root, name) {
  let current = root;
  const components = name.split('/');
  for (const [index, component] of components.entries()) {
    current = path.join(current, component);
    const stat = lstatSync(current);
    requireValue(!stat.isSymbolicLink() && (index === components.length - 1 ? stat.isFile() : stat.isDirectory()),
      `Application requires regular files and non-symlink parents: ${name}`);
  }
  const stat = lstatSync(current);
  requireValue(stat.nlink === 1 && (stat.mode & 0o7000) === 0, `Hardlinks and special file modes are unsupported: ${name}`);
  return { absolute: current, stat, hash: digest(readFileSync(current)) };
}

function sameMetadata(stat, target) {
  return (stat.mode & 0o777) === target.mode && stat.uid === target.uid && stat.gid === target.gid;
}

function replaceFile(root, target, content, expectedHash) {
  const initial = targetState(root, target.path);
  requireValue(initial.hash === expectedHash && sameMetadata(initial.stat, target), `Target changed before replacement: ${target.path}`);
  const temporary = path.join(path.dirname(initial.absolute), `.agentic-commerce-${randomUUID()}.pending`);
  let fd;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, content);
    fchownSync(fd, target.uid, target.gid);
    fchmodSync(fd, target.mode);
    fsyncSync(fd);
    closeSync(fd); fd = undefined;
    const current = targetState(root, target.path);
    requireValue(current.hash === expectedHash && sameMetadata(current.stat, target)
      && current.stat.ino === initial.stat.ino && current.stat.dev === initial.stat.dev, `Target changed while staging replacement: ${target.path}`);
    renameSync(temporary, initial.absolute);
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function applicationResult(bundle, applicationStatus, record) {
  return { runId: bundle.plan.runId, domain: bundle.plan.domain, platform: bundle.plan.platform,
    candidateRevision: bundle.candidate.revision, applicationStatus,
    changedPaths: bundle.candidate.changes.map((change) => change.path), qualityOutcome: bundle.execution.qualityOutcome,
    ...(record ? { beforeSnapshot: record.beforeSnapshot, afterSnapshot: record.afterSnapshot } : {}),
    directory: path.join(bundle.directory, 'application'),
    limitations: [bundle.plan.config.checks?.length
      ? 'Configured checks ran in a scoped copy; application is not delivery acceptance or full-project runtime validation.'
      : 'Application is not delivery acceptance; project tests were not executed.'] };
}

function prepareApplication(bundle) {
  const { directory, plan, execution, candidate, context } = bundle;
  const previous = loadApplication(directory, plan, execution);
  if (previous) {
    requireValue(previous.applicationStatus === 'applied', `Previous application needs manual reconciliation: ${path.join(directory, 'application', 'state.json')}`);
    requireValue(previous.expectedAfterSnapshot === previous.afterSnapshot
      && snapshotRepository(plan.snapshot.root).identity === previous.afterSnapshot
      && snapshotRepository(plan.snapshot.root, { replacementHashes: new Map(candidate.changes.map((change) => [change.path, change.beforeHash])) }).identity === plan.snapshot.identity,
    'Applied checkout changed; the candidate will not be replayed.');
    for (const target of previous.targets) {
      const current = targetState(plan.snapshot.root, target.path);
      requireValue(current.hash === target.afterHash && sameMetadata(current.stat, target), 'Applied target metadata changed.');
    }
    return { previous };
  }
  requireValue(!existsSync(path.join(directory, 'application')), 'An interrupted application record needs manual reconciliation.');
  requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed since planning; application is stale.');
  requireValue(equal(collectContext(plan), context), 'Frozen source context no longer matches the checkout.');
  const targets = candidate.changes.map((change) => {
    requireValue(!protectedPath.test(change.path), `Protected configuration, dependency, or schema path needs a separate authorized workflow: ${change.path}`);
    const current = targetState(plan.snapshot.root, change.path);
    requireValue(current.hash === change.beforeHash, `Target original hash changed: ${change.path}`);
    return { path: change.path, beforeHash: change.beforeHash, afterHash: change.afterHash, before: change.before,
      after: candidate.context.files.find((file) => file.path === change.path).content,
      mode: current.stat.mode & 0o777, uid: current.stat.uid, gid: current.stat.gid, status: 'pending' };
  });
  const expectedAfterSnapshot = snapshotRepository(plan.snapshot.root, {
    replacementHashes: new Map(targets.map((target) => [target.path, target.afterHash])),
  }).identity;
  requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed during application preparation.');
  return { targets, expectedAfterSnapshot };
}

export function applyCandidate(directory, { check = false, onProgress = () => {} } = {}) {
  const bundle = loadVerifiedProposal(directory);
  if (check) {
    const prepared = prepareApplication(bundle);
    return applicationResult(bundle, prepared.previous ? 'already-applied' : 'ready', prepared.previous);
  }
  const { plan, execution, candidate } = bundle;
  const lock = path.join(stateDirectory(plan.snapshot.root), 'application.lock');
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Another or interrupted application holds the repository lock: ${lock}`);
    throw error;
  }
  let record;
  let recordDirectory;
  const persist = (type, details = {}) => {
    record.events.push({ sequence: record.events.length + 1, at: new Date().toISOString(), type, ...details });
    const temporary = path.join(recordDirectory, `state-${randomUUID()}.pending.json`);
    const fd = openSync(temporary, 'wx', 0o600);
    try { writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temporary, path.join(recordDirectory, 'state.json'));
  };
  try {
    writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ runId: plan.runId, pid: process.pid }), { flag: 'wx', mode: 0o600 });
    const prepared = prepareApplication(bundle);
    if (prepared.previous) return applicationResult(bundle, 'already-applied', prepared.previous);
    recordDirectory = path.join(bundle.directory, 'application');
    mkdirSync(recordDirectory, { mode: 0o700 });
    record = { version: 1, runId: plan.runId, planRevision: digest(JSON.stringify(plan)), candidateRevision: candidate.revision,
      beforeSnapshot: plan.snapshot.identity, expectedAfterSnapshot: prepared.expectedAfterSnapshot,
      applicationStatus: 'applying', targets: prepared.targets, events: [], qualityOutcome: execution.qualityOutcome };
    persist('application.started');
    for (const target of record.targets) {
      target.status = 'writing';
      persist('file.started', { path: target.path });
      replaceFile(plan.snapshot.root, target, target.after, target.beforeHash);
      target.status = 'applied';
      persist('file.applied', { path: target.path });
      onProgress({ stage: 'file.applied', path: target.path });
    }
    const after = snapshotRepository(plan.snapshot.root);
    requireValue(after.identity === record.expectedAfterSnapshot, 'Checkout changed outside the candidate during application.');
    record.applicationStatus = 'applied'; record.afterSnapshot = after.identity;
    persist('application.finished');
    return applicationResult(bundle, 'applied', record);
  } catch (error) {
    if (record) {
      const conflicts = [];
      for (const target of [...record.targets].reverse().filter((target) => ['writing', 'applied'].includes(target.status))) {
        try {
          const current = targetState(plan.snapshot.root, target.path);
          requireValue(sameMetadata(current.stat, target), 'Target metadata changed.');
          if (current.hash !== target.beforeHash) {
            requireValue(current.hash === target.afterHash, 'Target content changed.');
            replaceFile(plan.snapshot.root, target, target.before, target.afterHash);
          }
          target.status = 'rolled-back';
        } catch { target.status = 'conflict'; conflicts.push(target.path); }
      }
      record.applicationStatus = conflicts.length ? 'recovery-required' : 'failed';
      record.error = error.message; record.conflicts = conflicts;
      try { persist('application.failed'); } catch { /* Preserve the previous journal if storage itself failed. */ }
      throw new Error(`${error.message}\nApplication ${record.applicationStatus}. Journal: ${path.join(recordDirectory, 'state.json')}`, { cause: error });
    }
    throw error;
  } finally {
    const owner = path.join(lock, 'owner.json');
    if (existsSync(owner)) unlinkSync(owner);
    rmdirSync(lock);
  }
}
