import { randomUUID } from 'node:crypto';
import { requireValue, resolveConfig, schedule } from './contracts.mjs';
import { domainProfile, roleGuidance } from './domains.mjs';
import { digest } from './snapshot.mjs';
import { selectStages } from './workflows.mjs';
import { resolveSkills } from './skills.mjs';
import { taskTools } from './tools.mjs';
import { integrationRegisterSchema } from './integrations.mjs';
import { executionContract } from './rework.mjs';

export function createPlan(input, snapshot = null, overrides = {}) {
  const config = resolveConfig(input, overrides);
  const profile = domainProfile(config.domain);
  requireValue(snapshot || ['planning', 'clarify'].includes(config.workflow), 'This workflow requires a repository snapshot.');
  const stages = selectStages(config);
  requireValue(stages.length <= config.budget.maxTaskDispatches, 'The selected route exceeds the task-dispatch budget.');
  const runId = randomUUID();
  const integrationContract = config.domain === 'adobe-commerce'
    ? { version: 1, revision: digest(JSON.stringify(integrationRegisterSchema())) } : null;
  const bindings = stages.map((stage) => ({ id: stage.id,
    skills: resolveSkills(config.domain, stage.role, { stage: stage.id, skills: config.skills }).map(({ content, ...metadata }) => metadata),
    tools: taskTools({ config }, stage),
  }));
  const requestRevision = digest(JSON.stringify({ config, executionContract, domainRevision: profile?.revision ?? null, bindings,
    ...(integrationContract ? { integrationContract } : {}) }));
  const tasks = stages.map((stage) => ({
    ...stage,
    runId,
    taskId: `${runId}/${stage.id}`,
    workflow: config.workflow,
    domain: config.domain,
    platform: config.platform,
    guidance: roleGuidance(profile, stage.role),
    skills: bindings.find(({ id }) => id === stage.id).skills,
    tools: bindings.find(({ id }) => id === stage.id).tools,
    attempt: 1,
    executionStatus: 'planned',
    qualityOutcome: 'not-assessed',
    inputs: {
      requestRevision,
      repositorySnapshot: snapshot?.identity ?? null,
      ...(integrationContract ? { integrationContractRevision: integrationContract.revision } : {}),
      // Future artifact revisions must be resolved before a worker can be dispatched.
      artifacts: stage.dependsOn.flatMap((id) => stages.find((candidate) => candidate.id === id)
        .outputs.map((type) => ({ id: `${id}/${type}`, revision: null, status: 'pending' }))),
    },
    scope: {
      paths: [...config.scope.paths],
      ...(config.scope.writePaths ? { writePaths: [...config.scope.writePaths] } : {}),
      environment: config.scope.environment,
      actions: ['repository.read', 'artifact.propose', ...stage.actions.filter((action) =>
        action === 'application.write' ? config.authorization.applicationChanges : config.authorization.testExecution)],
    },
    budget: { ...config.budget, usedTaskDispatches: 0 },
    limits: ['No worker is dispatched by this planner.', 'Unresolved artifact revisions require reconciliation before execution.'],
  }));
  return {
    version: 1,
    runId,
    createdAt: new Date().toISOString(),
    client: config.platform,
    platform: config.platform,
    domain: config.domain,
    domainProfile: profile ? { id: profile.id, version: profile.version, revision: profile.revision } : null,
    ...(integrationContract ? { integrationContract } : {}),
    executionStatus: 'planned',
    qualityOutcome: 'not-assessed',
    codebaseStatus: snapshot ? 'existing-repository' : 'new-project-proposal',
    requestRevision,
    executionContract: { ...executionContract },
    config: structuredClone(config),
    snapshot,
    budget: { ...config.budget, usedTaskDispatches: 0 },
    selectedRoles: [...new Set(['orchestrator', ...tasks.map((task) => task.role)])],
    tasks,
    waves: schedule(tasks),
    artifacts: tasks.flatMap((task) => task.outputs.map((type) => ({
      id: `${task.id}/${type}`, owner: task.taskId, type, revision: null, status: 'pending',
    }))),
    blockers: [
      ...(!['planning', 'review', 'feature', 'fix'].includes(config.workflow) ? ['This workflow supports planning only; its execution adapter is unavailable.'] : []),
      'Full-project runtime QA and delivery acceptance are unavailable. Configured checks use a temporary scoped copy.',
      ...(config.budget.maxReworkRounds > 0 ? [`Up to ${config.budget.maxReworkRounds} candidate revision rounds are authorized within the shared dispatch and deadline budgets.`] : []),
      ...(['feature', 'fix'].includes(config.workflow) ? ['Execution can propose replacements for existing explicit files and save an unapplied patch.'] : []),
    ],
  };
}
