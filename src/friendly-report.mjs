import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { requireValue } from './contracts.mjs';
import { digest, stateDirectory } from './snapshot.mjs';
import { formatProgress } from './terminal.mjs';

const terminalBytes = 6000, terminalLines = 100, reportLimit = 4 * 1024 * 1024;
const clean = (value) => stripVTControlCharacters(String(value)).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
const displayPath = (value) => JSON.stringify(String(value)).replace(/[\u007f-\u009f]/g,
  (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
const labels = { profile: 'Project and integration discovery', requirements: 'Requirements', design: 'Technical design',
  backlog: 'Work plan', reproduce: 'Reproduction', investigate: 'Investigation', implement: 'Implementation proposal',
  review: 'Independent review', validate: 'QA analysis', security: 'Security review', summary: 'Delivery summary' };

export function renderSummary(record) {
  const lines = [`Run: ${record.runId}`, `Created: ${record.createdAt}`, `Checkout: ${displayPath(record.repository)}`,
    `Platform: ${record.platform}`, `Status: ${record.executionStatus} | quality: ${record.qualityOutcome}`];
  if (!record.snapshotCurrent) lines.push('Historical evidence: the checkout has changed. Start a fresh run for current review or application.');
  if (record.applicationStatus) lines.push(`Application: ${record.applicationStatus}`);
  if (record.error) lines.push(`Stopped: ${record.error}`);
  const gaps = (record.results ?? []).filter((result) => result.outcome === 'blocked');
  if (record.executionStatus === 'completed' && gaps.length) lines.push(
    `Open prerequisites: ${gaps.map((result) => labels[result.stage] ?? result.stage).join(', ')}. Discovery analysis completed; implementation readiness remains unresolved.`);
  lines.push(formatProgress({ type: 'execution.finished', status: record.executionStatus,
    totals: record.usage ?? { reportedTasks: 0, inputTokens: 0, outputTokens: 0 }, dispatches: record.budget?.usedTaskDispatches ?? 0 }));
  if (record.integrations) lines.push(`Integrations: ${record.integrations.integrationCount} systems, ${record.integrations.flowCount} flows, ${record.integrations.blockingActions} blocking actions, ${record.integrations.unknowns} unknowns. Access/runtime states are supplied reports; live checks have not run.`);
  const original = record.acceptance ? (record.results ?? []).slice(0, record.results.findIndex((result) => result.stage === 'implement')) : record.results ?? [];
  const findings = [...original.flatMap((result) => result.findings), ...(record.acceptance?.findings ?? [])];
  lines.push(`Findings: ${findings.length}`);
  for (const finding of findings.slice(0, 3)) lines.push(`  ${finding.severity}: ${finding.message}`);
  for (const action of (record.integrations?.followUps ?? []).slice(0, 3)) lines.push(`Next: ${action.description} | owner: ${action.owner ?? 'unassigned'}`);
  if (record.candidate) lines.push(`Proposed files: ${record.candidate.changedPaths.map(displayPath).join(', ')}`);
  if (record.acceptance) lines.push(`Candidate attempt: ${record.acceptance.attempt}; proposal gate: ${record.acceptance.status}; acceptance coverage: ${record.acceptance.coverage}. Full delivery acceptance is unverified.`,
    `Earlier attempts remain historical evidence. Rework rounds used: ${record.reworkRoundsUsed ?? record.acceptance.attempt - 1}.`);
  if (record.acceptanceCurrent === false && record.candidate) lines.push(`Current candidate attempt ${record.candidate.attempt} has no completed gate. Any displayed acceptance gate belongs to an earlier candidate.`);
  lines.push(`Evidence: ${displayPath(record.savedRun)}`);
  return `${clean(lines.join('\n'))}\n`;
}

function integrationReport(register) {
  const lines = ['Access and runtime statuses describe supplied evidence only. No live connectivity, synchronization, or access checks were run.',
    'Discovery citations refer to the original supplied source; they remain historical after candidate changes.', 'Covered source:'];
  for (const name of register.coverage.paths) lines.push(`  ${displayPath(name)}`);
  for (const limitation of register.coverage.limitations) lines.push(`Coverage limit: ${limitation}`);
  for (const integration of register.integrations) {
    lines.push(`\n### ${integration.name} (${integration.category})`, `ID: ${integration.id}`,
      `Owners: ${integration.internalOwner ?? 'unassigned'}; vendor: ${integration.vendorOwner ?? 'unassigned'}`);
    for (const reference of integration.documentation) lines.push(`Documentation: ${reference}`);
    for (const citation of integration.evidence) lines.push(`Evidence: ${displayPath(citation.path)}:${citation.line} | sha256 ${citation.hash}`);
    for (const flow of integration.flows) {
      lines.push(`  Flow ${flow.name} (${flow.id}): ${flow.source} -> ${flow.target}`,
        `  Source of truth: ${flow.sourceOfTruth ?? 'unknown'}`,
        `  Implementation: ${flow.implementation}; contract: ${flow.contractStatus}; mapping: ${flow.mappingStatus}`);
      for (const reference of flow.contractReferences) lines.push(`  Contract reference: ${reference}`);
      for (const reference of flow.mappingReferences) lines.push(`  Mapping reference: ${reference}`);
      for (const criterion of flow.acceptanceCriteria) lines.push(`  Acceptance: ${criterion}`);
      for (const citation of flow.evidence) lines.push(`  Flow evidence: ${displayPath(citation.path)}:${citation.line} | sha256 ${citation.hash}`);
    }
    for (const environment of integration.environments) {
      const { access, runtime } = environment;
      lines.push(`  Environment: ${environment.name}`, `  Access: ${access.status}${access.checkedAt ? ` (reported ${access.checkedAt})` : ''}`,
        `  Authentication method: ${access.authenticationMethod ?? 'unknown'}`,
        `  Credential reference: ${access.credentialReference ?? 'unknown'} (logical reference only)`,
        `  Access request owner: ${access.requestOwner ?? 'unassigned'}`);
      for (const permission of access.permissions) lines.push(`  Permission: ${permission}`);
      for (const requirement of access.networkRequirements) lines.push(`  Network requirement: ${requirement}`);
      for (const citation of access.evidence) lines.push(`  Access evidence: ${displayPath(citation.path)}:${citation.line} | sha256 ${citation.hash}`);
      lines.push(`  Runtime: ${runtime.status}${runtime.checkedAt ? ` (reported ${runtime.checkedAt})` : ''}`,
        `  Reported tested flows: ${runtime.flows.length ? runtime.flows.join(', ') : 'none'}`);
      for (const citation of runtime.evidence) lines.push(`  Runtime evidence: ${displayPath(citation.path)}:${citation.line} | sha256 ${citation.hash}`);
    }
    for (const action of integration.nextActions) lines.push(`  ${action.blocking ? 'Blocker' : 'Next'}: ${action.description} | owner: ${action.owner ?? 'unassigned'}`);
    for (const unknown of integration.unknowns) lines.push(`  Unknown: ${unknown}`);
  }
  if (!register.integrations.length) lines.push('No integrations observed in the supplied scope; this does not establish project-wide absence.');
  for (const unknown of register.unknowns) lines.push(`Unknown: ${unknown}`);
  return lines.join('\n');
}

export function renderReport(record) {
  const sections = ['# AgenticCommerce workflow report', renderSummary(record).trimEnd(),
    'Completed analysis does not establish full Commerce runtime or release readiness. Proposed changes remain subject to separate guarded application.'];
  for (const result of record.results ?? []) {
    sections.push(`## ${labels[result.stage] ?? result.stage}${result.attempt > 1 ? ` (attempt ${result.attempt})` : ''}`, `Outcome: ${result.outcome}`);
    for (const artifact of result.artifacts) {
      sections.push(`### ${artifact.type}`, artifact.type === 'integration-register'
        ? integrationReport(JSON.parse(artifact.content)) : artifact.content);
    }
    for (const finding of result.findings) sections.push(`Finding (${finding.severity}): ${finding.message}\n${finding.evidence.map((citation) => `  ${displayPath(citation.path)}:${citation.line} | sha256 ${citation.hash}`).join('\n')}`);
    for (const question of result.questions) sections.push(`Question: ${question}`);
    for (const limitation of result.limitations) sections.push(`Limit: ${limitation}`);
  }
  return `${clean(sections.join('\n\n'))}\n`;
}

function safeParents(directory) {
  requireValue(typeof directory === 'string' && path.isAbsolute(directory) && path.resolve(directory) === directory,
    'Report directory must be an exact absolute saved-run path.');
  let current = path.parse(directory).root;
  for (const part of directory.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = lstatSync(current);
    requireValue(!stat.isSymbolicLink() && stat.isDirectory(), 'Report parents must be existing directories without symlinks.');
  }
}

function saveReport(record, body) {
  requireValue(Buffer.byteLength(body) <= reportLimit, 'Rendered report exceeds the 4 MiB export limit. Use terminal output instead.');
  safeParents(record.savedRun);
  requireValue(path.basename(record.savedRun) === record.runId
    && path.dirname(record.savedRun) === stateDirectory(record.repository), 'Reports must stay in their original saved-run Git metadata directory.');
  const file = path.join(record.savedRun, `report-${digest(body)}.md`);
  let descriptor;
  try {
    try { descriptor = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = lstatSync(file);
      requireValue(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= reportLimit
        && (stat.mode & 0o077) === 0, 'Existing report must be a private bounded regular file with one link.');
      descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const opened = fstatSync(descriptor);
      requireValue(opened.isFile() && opened.nlink === 1 && opened.size <= reportLimit
        && opened.dev === stat.dev && opened.ino === stat.ino && (opened.mode & 0o077) === 0,
      'Existing report changed while opening it.');
      const bytes = readFileSync(descriptor);
      requireValue(Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes) && bytes.equals(Buffer.from(body)),
        'Existing report differs from this derived output; it was not overwritten.');
      return file;
    }
    writeFileSync(descriptor, body, 'utf8');
    const stat = fstatSync(descriptor);
    requireValue(stat.isFile() && stat.nlink === 1 && stat.size === Buffer.byteLength(body), 'Report export did not produce the expected regular file.');
    return file;
  } finally { if (descriptor !== undefined) closeSync(descriptor); }
}

export function presentReport(record, { mode = 'auto', write = (text) => process.stdout.write(text) } = {}) {
  requireValue(['auto', 'terminal', 'file'].includes(mode), 'Choose report output auto, terminal, or file.');
  requireValue(typeof write === 'function', 'Report output needs a writer.');
  const body = renderReport(record), bytes = Buffer.byteLength(body);
  const lines = body.replace(/\n$/, '').split('\n').length;
  if (mode === 'terminal' || (mode === 'auto' && bytes <= terminalBytes && lines <= terminalLines)) {
    write(body);
    return { destination: 'terminal', bytes };
  }
  const file = saveReport(record, body);
  const quotedRepository = "'" + record.repository.replaceAll("'", "'\\''") + "'";
  write(`${renderSummary(record)}\nFull report saved: ${displayPath(file)}\nRead in the terminal: commerce report --output terminal --repo ${quotedRepository} --run ${record.runId}\n`);
  return { destination: 'file', file, bytes };
}
