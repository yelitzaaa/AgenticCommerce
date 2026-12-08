import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { candidatePatch, candidateRevision } from './candidate.mjs';
import { digest, snapshotRepository, stateDirectory } from './snapshot.mjs';
import { integrationSummary, parseIntegrationRegister } from './integrations.mjs';

export function savePlan(plan) {
  requireValue(plan.snapshot, 'Persistent plans currently require a Git repository.');
  const root = stateDirectory(plan.snapshot.root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const pending = path.join(root, `.pending-${plan.runId}`);
  const destination = path.join(root, plan.runId);
  mkdirSync(pending, { mode: 0o700 });
  const body = `${JSON.stringify(plan, null, 2)}\n`;
  const event = { sequence: 1, type: 'plan.created', runId: plan.runId, at: plan.createdAt, planDigest: digest(body) };
  writeFileSync(path.join(pending, 'run.json'), body, { flag: 'wx', mode: 0o600 });
  writeFileSync(path.join(pending, 'events.jsonl'), `${JSON.stringify(event)}\n`, { flag: 'wx', mode: 0o600 });
  // Publish the complete initial record together; interrupted pending directories remain unpublished.
  renameSync(pending, destination);
  return destination;
}

export function loadPlan(directory) {
  const body = readFileSync(path.join(directory, 'run.json'), 'utf8');
  const plan = JSON.parse(body);
  const events = readFileSync(path.join(directory, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  requireValue(plan.version === 1 && plan.executionStatus === 'planned', 'Unsupported or non-planning run state.');
  requireValue(events.length === 1 && events[0].sequence === 1 && events[0].type === 'plan.created'
    && events[0].runId === plan.runId && events[0].planDigest === digest(body), 'Plan and event record are inconsistent.');
  return plan;
}

export function loadExecution(directory, plan = loadPlan(directory)) {
  const executionFile = path.join(directory, 'execution', 'state.json');
  if (existsSync(executionFile)) {
    const execution = JSON.parse(readFileSync(executionFile, 'utf8'));
    requireValue(execution.version === 1 && execution.runId === plan.runId
      && execution.planRevision === digest(JSON.stringify(plan))
      && ['running', 'completed', 'failed', 'blocked', 'cancelled'].includes(execution.executionStatus)
      && Array.isArray(execution.events) && execution.events.length > 0
      && execution.events.every((event, index) => event.sequence === index + 1), 'Execution record does not match its saved plan.');
    if (execution.candidate) {
      const candidate = JSON.parse(readFileSync(path.join(path.dirname(executionFile), 'candidate.json'), 'utf8'));
      const patchFile = path.resolve(path.dirname(executionFile), 'candidate.patch');
      requireValue(candidate.revision === execution.candidate.revision && candidate.revision === candidateRevision(candidate)
        && candidate.baseSnapshot === plan.snapshot.identity && candidate.context.revision === execution.candidate.contextRevision
        && execution.candidate.patch === patchFile && digest(readFileSync(patchFile)) === execution.candidate.patchRevision
        && digest(candidatePatch(candidate)) === execution.candidate.patchRevision, 'Saved candidate or patch is inconsistent.');
    }
    const profile = execution.tasks?.find(({ id }) => id === 'profile');
    if (plan.tasks.find(({ id }) => id === 'profile')?.outputs.includes('integration-register') && profile?.executionStatus === 'completed') {
      const root = path.dirname(executionFile);
      const result = JSON.parse(readFileSync(path.join(root, 'profile.result.json'), 'utf8'));
      const register = result.artifacts?.find(({ type }) => type === 'integration-register');
      const manifest = execution.artifacts?.find(({ id }) => id === 'profile/integration-register');
      const context = JSON.parse(readFileSync(path.join(root, 'context.json'), 'utf8'));
      requireValue(register && profile.resultRevision === digest(JSON.stringify(result))
        && manifest?.revision === digest(JSON.stringify(register))
        && context.revision === execution.contextRevision && context.revision === digest(JSON.stringify(context.files)),
      'Saved integration register, source context, or artifact revision changed.');
      const summary = integrationSummary(parseIntegrationRegister(register.content, { context }));
      requireValue(JSON.stringify(summary) === JSON.stringify(execution.integrations), 'Saved integration summary changed.');
    } else requireValue(execution.integrations === undefined, 'An integration summary requires an accepted discovery register.');
    return execution;
  }
  return null;
}

export function loadApplication(directory, plan, execution) {
  const file = path.join(directory, 'application', 'state.json');
  if (!existsSync(file)) return null;
  const record = JSON.parse(readFileSync(file, 'utf8'));
  requireValue(record.version === 1 && record.runId === plan.runId && record.planRevision === digest(JSON.stringify(plan))
    && record.candidateRevision === execution?.candidate?.revision && record.beforeSnapshot === plan.snapshot.identity
    && ['applying', 'applied', 'failed', 'recovery-required'].includes(record.applicationStatus)
    && Array.isArray(record.events) && record.events.length > 0 && record.events.every((event, index) => event.sequence === index + 1),
  'Application record does not match its saved run.');
  const candidate = JSON.parse(readFileSync(path.join(directory, 'execution', 'candidate.json'), 'utf8'));
  requireValue(record.qualityOutcome === execution.qualityOutcome && Array.isArray(record.targets)
    && record.targets.length === candidate.changes.length && record.targets.every((target, index) => {
      const change = candidate.changes[index];
      return target.path === change.path && target.beforeHash === change.beforeHash && target.afterHash === change.afterHash
        && target.before === change.before && target.after === candidate.context.files.find((entry) => entry.path === target.path)?.content
        && Number.isInteger(target.mode) && target.mode >= 0 && target.mode <= 0o777
        && Number.isInteger(target.uid) && Number.isInteger(target.gid)
        && ['pending', 'writing', 'applied', 'rolled-back', 'conflict'].includes(target.status);
    }) && (record.applicationStatus !== 'applied' || (record.afterSnapshot === record.expectedAfterSnapshot
      && typeof record.afterSnapshot === 'string' && record.targets.every((target) => target.status === 'applied'))),
  'Application journal targets or outcome changed.');
  return record;
}

export function inspectPlan(directory) {
  const plan = loadPlan(directory);
  const selection = { domain: plan.domain ?? 'generic', platform: plan.platform ?? plan.client };
  const execution = loadExecution(directory, plan);
  const application = loadApplication(directory, plan, execution);
  const current = snapshotRepository(plan.snapshot.root);
  const expected = application?.applicationStatus === 'applied' ? application.afterSnapshot : plan.snapshot.identity;
  const snapshotCurrent = current.identity === expected && (application?.applicationStatus !== 'applied'
    || snapshotRepository(plan.snapshot.root, { replacementHashes: new Map(application.targets.map((target) => [target.path, target.beforeHash])) }).identity === plan.snapshot.identity);
  requireValue(snapshotCurrent || application,
    'Repository changed since planning or application; generate a fresh plan before execution.');
  if (execution) {
    return { runId: plan.runId, ...selection, snapshotCurrent, executionStatus: execution.executionStatus,
      qualityOutcome: execution.qualityOutcome, budget: execution.budget,
      ...(execution.integrations ? { integrations: execution.integrations } : {}),
      checks: execution.tasks.filter((task) => task.checkStatus && task.checkStatus !== 'not-run')
        .map((task) => ({ stage: task.id, status: task.checkStatus, evidenceRevision: task.checkEvidenceRevision })),
      ...(execution.candidate ? { candidate: execution.candidate } : {}),
      ...(application ? { applicationStatus: application.applicationStatus, applicationDirectory: path.resolve(directory, 'application') } : {}),
      directory: path.resolve(directory, 'execution') };
  }
  return { runId: plan.runId, ...selection, snapshotCurrent: true, executionStatus: plan.executionStatus, qualityOutcome: plan.qualityOutcome };
}
