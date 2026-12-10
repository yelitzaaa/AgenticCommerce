const stage = (id, role, dependsOn, outputs, objective, actions = []) => ({
  id, role, dependsOn, outputs, objective, actions,
});

export const roles = [
  'orchestrator', 'business-analyst', 'technical-architect', 'project-manager',
  'developer', 'code-reviewer', 'qa', 'security',
];

const profile = () => stage('profile', 'orchestrator', [], ['project-profile'],
  'Verify project facts, runtime commands, source locations, and unknowns.');
const requirements = () => stage('requirements', 'business-analyst', ['profile'], ['requirements'],
  'Define observable acceptance criteria, assumptions, and open decisions.');
const design = () => stage('design', 'technical-architect', ['requirements'], ['technical-design'],
  'Inspect applicable evidence and propose a bounded technical approach.');
const backlog = () => stage('backlog', 'project-manager', ['design'], ['work-plan', 'estimate'],
  'Draft work packages, dependencies, and estimates with assumptions. Document unsupported estimates as gaps and continue when technical scope is sufficiently defined.');
const reproduction = () => stage('reproduce', 'qa', ['profile'], ['reproduction'],
  'Document reproduction steps and distinguish observed from expected behavior.', ['test.execute']);
const investigate = () => stage('investigate', 'developer', ['reproduce'], ['investigation'],
  'Investigate the cause and propose a fix without changing application code.');
const implement = (dependency) => stage('implement', 'developer', [dependency], ['implementation'],
  'Implement the authorized bounded change and record its candidate snapshot.', ['application.write']);
const review = (dependency) => stage('review', 'code-reviewer', [dependency], ['code-review'],
  'Independently review the scoped candidate and return evidence-backed findings.');
const qa = () => stage('validate', 'qa', ['implement'], ['validation'],
  'Map acceptance criteria to checks on the exact reviewed candidate.', ['test.execute']);
const summary = (dependencies) => stage('summary', 'project-manager', dependencies, ['delivery-summary'],
  'Consolidate delivered artifacts, evidence status, unresolved findings, and remaining actions.');

export const workflows = {
  feature: () => [profile(), requirements(), design(), backlog(), implement('backlog'), review('implement'), qa(), summary(['review', 'validate'])],
  planning: () => [profile(), requirements(), design(), backlog()],
  investigate: () => [profile(), reproduction(), investigate()],
  fix: () => [profile(), reproduction(), investigate(), implement('investigate'), review('implement'), qa()],
  review: () => [profile(), review('profile')],
  audit: () => [profile(),
    stage('architecture-audit', 'technical-architect', ['profile'], ['architecture-findings'], 'Inspect the named components and their compatibility boundaries.'),
    review('profile'), summary(['architecture-audit', 'review'])],
  clarify: () => [profile(), requirements()],
};

export const securityAreas = [
  'authentication', 'authorization', 'tenant-isolation', 'customer-data',
  'payment-data', 'untrusted-input', 'credentials', 'external-trust',
];

export function selectStages(config) {
  const stages = workflows[config.workflow]();
  if (config.acceptanceCriteria) stages.find(({ id }) => id === 'validate').outputs.push('acceptance-coverage');
  if (config.security.assessment !== 'not-required' || config.security.areas.length) {
    const dependency = stages.some(({ id }) => id === 'implement') ? 'implement'
      : stages.some(({ id }) => id === 'design') ? 'design' : 'profile';
    stages.push(stage('security', 'security', [dependency], ['security-review'],
      config.security.assessment === 'unknown'
        ? 'Assess unresolved security risk and record required review or explicit limits.'
        : 'Review activated security boundaries and record findings or explicit limits.'));
    const closeout = stages.find(({ id }) => id === 'summary');
    if (closeout) closeout.dependsOn.push('security');
  }
  if (['feature', 'fix'].includes(config.workflow)) {
    const references = config.workflow === 'feature' ? ['requirements', 'design'] : ['reproduce', 'investigate'];
    for (const current of stages.filter(({ id }) => ['implement', 'review', 'validate', 'security', 'summary'].includes(id))) {
      current.dependsOn = [...new Set([...current.dependsOn, ...references])];
    }
    const closeout = stages.find(({ id }) => id === 'summary');
    if (closeout) closeout.dependsOn.push('backlog');
  }
  if (config.domain === 'adobe-commerce') {
    const discovery = stages.find(({ id }) => id === 'profile');
    discovery.outputs.push('integration-register');
    discovery.objective += ' Inventory observed third-party integration flows, owners, contract/mapping gaps, and separate environment access/runtime reports with supplied evidence.';
    for (const current of stages.filter(({ id }) => id !== 'profile')) {
      current.dependsOn = [...new Set([...current.dependsOn, 'profile'])];
    }
  }
  return stages;
}
