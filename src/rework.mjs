import path from 'node:path';
import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key));
const text = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 30000;
const reviewers = ['review', 'validate', 'security'];

export const executionContract = Object.freeze({ version: 2, acceptance: 'configured-check-coverage-v1', rework: 'candidate-rounds-v1' });
export const attemptPrefix = (id, attempt = 1) => attempt === 1 ? id : `${id}.attempt-${attempt}`;
export const candidatePrefix = (attempt = 1) => attemptPrefix('candidate', attempt);
export const qualityPrefix = (attempt = 1) => attemptPrefix('quality', attempt);

export function validateAcceptanceConfig(config) {
  if (config.acceptanceCriteria === undefined) return;
  requireValue(['feature', 'fix'].includes(config.workflow) && Array.isArray(config.acceptanceCriteria)
    && config.acceptanceCriteria.length > 0 && config.acceptanceCriteria.length <= 32,
  'Acceptance criteria require a feature/fix workflow and 1 to 32 explicit criteria.');
  const ids = new Set();
  for (const criterion of config.acceptanceCriteria) {
    requireValue(keys(criterion, ['id', 'description', 'checkIds']) && typeof criterion.id === 'string'
      && /^[a-z][a-z0-9-]{0,63}$/.test(criterion.id) && !ids.has(criterion.id) && text(criterion.description)
      && Array.isArray(criterion.checkIds) && new Set(criterion.checkIds).size === criterion.checkIds.length
      && criterion.checkIds.every((id) => config.checks?.some((check) => check.id === id)),
    'Each acceptance criterion requires a unique id, description, and explicitly configured checkIds.');
    ids.add(criterion.id);
  }
}

export function executionTask(task, attempt = 1, previousQuality = null) {
  if (attempt === 1) return task;
  requireValue(previousQuality?.attempt === attempt - 1 && previousQuality.retryable,
    'Rework requires the preceding candidate rejection.');
  const findings = previousQuality.findings.filter((finding) => finding.stage === task.id);
  return { ...task, taskId: `${task.taskId}/attempt-${attempt}`, attempt,
    outputs: [...task.outputs, ...(reviewers.includes(task.id) && findings.length ? ['finding-dispositions'] : [])],
    rework: structuredClone(previousQuality) };
}

export function candidateState(candidate, root, attempt = 1) {
  return { revision: candidate.revision, baseSnapshot: candidate.baseSnapshot,
    contextRevision: candidate.context.revision, changedPaths: candidate.changes.map((change) => change.path),
    attempt, status: 'proposed', patch: path.resolve(root, `${candidatePrefix(attempt)}.patch`), patchRevision: digest(candidate.patch) };
}

export function parseCoverage(content, input) {
  const coverage = JSON.parse(content);
  requireValue(keys(coverage, ['candidateRevision', 'criteria']) && coverage.candidateRevision === input.candidate?.revision
    && Array.isArray(coverage.criteria) && coverage.criteria.length === input.acceptanceCriteria.length,
  'Acceptance coverage must identify the exact candidate and every configured criterion.');
  coverage.criteria.forEach((entry, index) => {
    const criterion = input.acceptanceCriteria[index];
    const checks = criterion.checkIds.map((id) => input.checkEvidence.find((record) => record.call.arguments.id === id));
    requireValue(keys(entry, ['id', 'status', 'evidenceRevisions', 'notes']) && entry.id === criterion.id
      && ['passed', 'failed', 'unverified'].includes(entry.status) && text(entry.notes)
      && checks.every(Boolean) && same(entry.evidenceRevisions, checks.map((record) => record.revision)),
    'Acceptance coverage requires ordered criteria and their exact executed check-evidence revisions.');
    requireValue(entry.status !== 'passed' || (checks.length > 0 && checks.every((record) => record.output.output.status === 'passed')),
      'A criterion cannot pass without successful configured check evidence.');
    requireValue(checks.length > 0 || entry.status === 'unverified', 'Unmapped acceptance criteria must remain unverified.');
  });
  return coverage;
}

export function parseDispositions(content, input, result) {
  const dispositions = JSON.parse(content);
  const expected = input.task.rework.findings.filter((finding) => finding.stage === input.task.id);
  requireValue(keys(dispositions, ['candidateRevision', 'findings']) && dispositions.candidateRevision === input.candidate?.revision
    && Array.isArray(dispositions.findings) && dispositions.findings.length === expected.length,
  'Finding dispositions must identify the current candidate and every prior finding for this role.');
  dispositions.findings.forEach((entry, index) => {
    requireValue(keys(entry, ['id', 'status', 'evidence', 'notes']) && entry.id === expected[index].id
      && ['resolved', 'unresolved'].includes(entry.status) && text(entry.notes)
      && Array.isArray(entry.evidence) && entry.evidence.length > 0,
    'Each prior finding requires an ordered disposition with current source evidence.');
    for (const citation of entry.evidence) {
      const file = input.context.files.find((source) => source.path === citation?.path);
      requireValue(keys(citation, ['path', 'line', 'hash']) && file && citation.hash === file.hash
        && Number.isInteger(citation.line) && (file.lines === 0 ? citation.line === 0 : citation.line >= 1 && citation.line <= file.lines),
      'Finding dispositions must cite the current candidate source.');
    }
    requireValue(entry.status !== 'unresolved' || result.outcome !== 'delivered', 'Unresolved prior findings cannot claim delivery.');
  });
  return dispositions;
}

export function qualityGate(plan, attempt, candidate, results, checks, previousQuality = null) {
  const route = plan.waves.flat();
  const candidateStages = route.slice(route.indexOf('implement'));
  const current = candidateStages.map((stage) => results.findLast((result) => result.stage === stage));
  requireValue(candidate && current.every(Boolean), 'Candidate quality requires every planned candidate stage.');
  const dispositions = current.flatMap((result) => {
    const artifact = result.artifacts.find(({ type }) => type === 'finding-dispositions');
    return artifact ? JSON.parse(artifact.content).findings : [];
  });
  const resolved = new Set(dispositions.filter((entry) => entry.status === 'resolved').map((entry) => entry.id));
  const findings = [...(previousQuality?.findings ?? []).filter((finding) => !resolved.has(finding.id))];
  for (const result of current) for (const [index, finding] of result.findings.entries()) {
    const resultRevision = digest(JSON.stringify(result));
    findings.push({ id: digest(JSON.stringify({ stage: result.stage, candidateRevision: candidate.revision, resultRevision, index })),
      stage: result.stage, candidateRevision: candidate.revision, resultRevision, ...finding });
  }
  const coverageArtifact = current.find((result) => result.stage === 'validate').artifacts.find(({ type }) => type === 'acceptance-coverage');
  const criteria = coverageArtifact ? JSON.parse(coverageArtifact.content).criteria : [];
  const coverage = !plan.config.acceptanceCriteria ? 'not-configured'
    : criteria.some((entry) => entry.status === 'unverified') ? 'unverified'
      : criteria.some((entry) => entry.status === 'failed') ? 'failed' : 'passed';
  const failedChecks = checks.filter((record) => record.output.output.status !== 'passed');
  const blocked = current.some((result) => result.outcome === 'blocked')
    || failedChecks.some((record) => record.output.output.status === 'blocked');
  const ready = !blocked && current.every((result) => result.outcome === 'delivered')
    && findings.length === 0 && failedChecks.length === 0 && ['not-configured', 'passed'].includes(coverage);
  return { version: 1, attempt, candidateRevision: candidate.revision, status: ready ? 'ready' : 'rejected', coverage,
    criteria, findings, dispositions,
    checks: checks.map((record) => ({ revision: record.revision, ...record.output.output,
      stdout: record.output.output.stdout.slice(0, 2048), stderr: record.output.output.stderr.slice(0, 2048),
      previewTruncated: record.output.output.stdout.length > 2048 || record.output.output.stderr.length > 2048 })),
    stages: current.map((result) => ({ stage: result.stage, resultRevision: digest(JSON.stringify(result)), inputRevision: result.inputRevision })),
    retryable: !ready && !blocked && coverage !== 'unverified'
      && current.every((result) => reviewers.includes(result.stage) || result.outcome === 'delivered')
      && (current.some((result) => reviewers.includes(result.stage) && result.findings.length > 0) || failedChecks.length > 0),
    deliveryAccepted: false };
}

export function qualityOutcome(results, quality = null) {
  const original = quality ? results.slice(0, results.findIndex((result) => result.stage === 'implement')) : results;
  return original.some((result) => result.findings.length || result.outcome === 'blocked')
    || (quality && quality.status !== 'ready') ? 'findings' : 'limited';
}
