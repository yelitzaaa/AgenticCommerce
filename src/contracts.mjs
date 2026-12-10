import path from 'node:path';
import { roles, securityAreas, workflows } from './workflows.mjs';
import { validateSkillSelection } from './skills.mjs';
import { validateChecks } from './tools.mjs';
import { validateAcceptanceConfig } from './rework.mjs';

export function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateConfig(config) {
  requireValue(config?.version === 1, 'Request version must be 1.');
  requireValue(config.domain === undefined || ['generic', 'adobe-commerce'].includes(config.domain), 'Supported domains are generic and adobe-commerce.');
  requireValue(config.platform === undefined || ['codex', 'copilot', 'claude'].includes(config.platform), 'Supported AI platforms are codex, copilot, and claude.');
  requireValue(Object.hasOwn(workflows, config.workflow), 'Choose an explicit supported workflow.');
  requireValue(typeof config.request === 'string' && config.request.trim(), 'Request text is required.');
  requireValue(Array.isArray(config.scope?.paths) && config.scope.paths.length, 'At least one scoped path is required.');
  for (const entry of config.scope.paths) {
    requireValue(typeof entry === 'string' && entry.length && !entry.includes('\\')
      && !path.posix.isAbsolute(entry) && !entry.split('/').includes('..')
      && !entry.split('/').includes('.git') && !entry.includes('\0'),
    'Scope paths must be relative and cannot escape the repository or include .git.');
  }
  if (config.scope.writePaths !== undefined) requireValue(Array.isArray(config.scope.writePaths)
    && config.scope.writePaths.length > 0 && new Set(config.scope.writePaths).size === config.scope.writePaths.length
    && config.scope.writePaths.every((entry) => config.scope.paths.includes(entry)),
  'Write paths must be a nonempty unique subset of the supplied source paths.');
  requireValue(config.scope.environment === 'local', 'Only the local environment is supported.');
  requireValue(typeof config.authorization?.applicationChanges === 'boolean'
    && typeof config.authorization?.testExecution === 'boolean', 'Explicit application and test authorization is required.');
  if (['feature', 'fix'].includes(config.workflow)) {
    requireValue(config.authorization.applicationChanges, 'This workflow requires application-change authorization; use planning or investigate instead.');
  } else {
    requireValue(!config.authorization.applicationChanges, 'This workflow cannot authorize application changes.');
  }
  requireValue(['required', 'not-required', 'unknown'].includes(config.security?.assessment), 'An explicit security assessment is required.');
  requireValue(typeof config.security.reason === 'string' && config.security.reason.trim(), 'Document the security assessment reason.');
  requireValue(Array.isArray(config.security.areas) && config.security.areas.every((area) => securityAreas.includes(area)), 'Security areas must use supported names.');
  requireValue(!(config.security.assessment === 'not-required' && config.security.areas.length), 'Known security boundaries cannot be marked not-required.');
  requireValue(Number.isInteger(config.budget?.maxTaskDispatches) && config.budget.maxTaskDispatches > 0, 'A positive task-dispatch budget is required.');
  requireValue(Number.isInteger(config.budget.maxReworkRounds) && config.budget.maxReworkRounds >= 0
    && config.budget.maxReworkRounds <= 2, 'This foundation supports a rework limit from 0 to 2.');
  requireValue(config.budget.maxReworkRounds === 0 || ['feature', 'fix'].includes(config.workflow),
    'Rework is available only for explicitly selected feature/fix workflows.');
  requireValue(config.budget.maxToolCallsPerTask === undefined || (Number.isInteger(config.budget.maxToolCallsPerTask)
    && config.budget.maxToolCallsPerTask >= 0 && config.budget.maxToolCallsPerTask <= 3), 'Tool calls per task must be between 0 and 3.');
  validateSkillSelection(config);
  validateChecks(config);
  validateAcceptanceConfig(config);
  return config;
}

export function resolveConfig(input, overrides = {}) {
  const { domain, platform, skills, ...request } = input ?? {};
  const selected = (key, saved, fallback) => overrides[key] !== undefined ? overrides[key]
    : saved === undefined ? fallback : saved;
  const selectedSkills = selected('skills', skills, undefined);
  return validateConfig({ ...request, domain: selected('domain', domain, 'generic'), platform: selected('platform', platform, 'codex'),
    ...(selectedSkills === undefined ? {} : { skills: selectedSkills }) });
}

export function schedule(tasks) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  requireValue(byId.size === tasks.length, 'Task identifiers must be unique.');
  for (const task of tasks) {
    requireValue(roles.includes(task.role), `Unknown role: ${task.role}`);
    requireValue(Array.isArray(task.outputs) && task.outputs.length, `Missing output contract: ${task.id}`);
    requireValue(task.dependsOn.every((id) => byId.has(id)), `Unknown dependency: ${task.id}`);
  }
  const completed = new Set();
  const waves = [];
  while (completed.size < tasks.length) {
    const ready = tasks.filter((task) => !completed.has(task.id)
      && task.dependsOn.every((id) => completed.has(id))).map((task) => task.id);
    requireValue(ready.length, 'Workflow dependencies contain a cycle.');
    waves.push(ready);
    ready.forEach((id) => completed.add(id));
  }
  return waves;
}

export function validateEvidence(evidence, expected) {
  requireValue(evidence?.executionStatus === 'completed', 'Evidence has not completed execution.');
  requireValue(evidence.qualityOutcome === 'passed', 'Evidence does not report a passed outcome.');
  for (const key of ['candidate', 'requirementsRevision', 'designRevision']) {
    requireValue(typeof expected[key] === 'string' && expected[key].length
      && evidence[key] === expected[key], `Missing or stale evidence: ${key}`);
  }
  requireValue(Array.isArray(evidence.records) && evidence.records.length, 'Supporting evidence records are required.');
  return evidence;
}
