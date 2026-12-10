const number = (value) => value.toLocaleString('en-US');

export const stageLabels = Object.freeze({
  profile: 'Project and integration discovery', requirements: 'Requirements', design: 'Technical design',
  backlog: 'Work plan', reproduce: 'Reproduction', investigate: 'Investigation', implement: 'Implementation',
  review: 'Code review', validate: 'QA validation', security: 'Security review', summary: 'Delivery summary',
  'architecture-audit': 'Architecture audit',
});

export const stageLabel = (stage) => stageLabels[stage] ?? stage;

export const activityLabels = Object.freeze({
  'session-started': 'Model session started',
  'response-started': 'Model turn started; waiting for a result',
  'response-received': 'Response content received; awaiting result validation',
});
const goals = {
  profile: 'Inspect supplied project and integration evidence', requirements: 'Define requirements and acceptance criteria',
  design: 'Develop a technical design from the supplied evidence', backlog: 'Break the design into work and open questions',
  reproduce: 'Document reproduction steps from the evidence', investigate: 'Investigate the reported defect',
  implement: 'Prepare an authorized existing-file change proposal', review: 'Review the scoped evidence and change proposal',
  validate: 'Assess acceptance coverage and authorized checks', security: 'Assess security boundaries and unresolved risks',
  summary: 'Summarize saved artifacts, findings and coverage gaps',
};
export const formatDuration = (seconds) => {
  const value = Math.max(0, Math.round(seconds));
  return value < 60 ? `${value}s` : `${Math.floor(value / 60)}m${value % 60 ? ` ${value % 60}s` : ''}`;
};
export const formatEstimate = (estimate) => `${formatDuration(estimate.minSeconds)}–${formatDuration(estimate.maxSeconds)}`;

export function formatExecutionSummary(plan, timing) {
  const route = plan.waves.flat();
  return [
    'Planned steps (work has not started):',
    ...route.map((id, index) => `${index + 1}. ${stageLabel(id)} · ${plan.tasks.find((task) => task.id === id).role}`),
    ...(timing ? [`Estimated total: ${formatDuration(timing.totalMinSeconds)}–${formatDuration(timing.totalMaxSeconds)} (rough; uncalibrated)`] : []),
    'Add --verbose for per-step estimates, skills, available tools and artifacts.',
  ].join('\n');
}

export function formatExecutionPlan(plan, timing) {
  const route = plan.waves.flat();
  return [
    'Planned steps (work has not started):',
    ...route.flatMap((id, index) => {
      const task = plan.tasks.find((entry) => entry.id === id);
      const estimate = timing?.steps.find((entry) => entry.stage === id);
      return [`${index + 1}/${route.length} ${stageLabel(id)}`,
        `  Worker: ${task.role}`,
        ...(estimate ? [`  Estimated time: ${formatEstimate(estimate)} (${estimate.basis})`] : []),
        ...(goals[id] ? [`  Goal: ${goals[id]}`] : []), '  Skills:',
        ...(task.skills.length ? task.skills.map(({ id: skill }) => `    ${skill}`) : ['    none']),
        '  Available tools:',
        ...(task.tools.length ? task.tools.map(({ name }) => `    ${name}`) : ['    none']),
        '  Expected artifacts:', ...task.outputs.map((type) => `    ${type}`)];
    }),
    'Available tools are permissions, not evidence of a tool call.',
    'Actual worker turns and broker calls appear as they run.',
    'Token usage is per model turn; per-skill usage is unavailable.',
    ...(plan.budget.maxReworkRounds > 0 ? [`Rework: up to ${plan.budget.maxReworkRounds} additional candidate rounds within the same budgets. Later attempts are planned only after an actionable rejection.`] : []),
    ...(timing ? [`Estimated total: ${formatDuration(timing.totalMinSeconds)}–${formatDuration(timing.totalMaxSeconds)}`,
      'Rough estimates use stage type and scoped source size, not measured speed.',
      'Provider latency and tool continuations can exceed these ranges.'] : []),
  ].join('\n');
}

function runUsage(usage, dispatches) {
  const coverage = `${usage.reportedTasks}/${dispatches} turns reported`;
  if (!usage.reportedTasks) return `unavailable (${coverage})`;
  const total = usage.inputTokens + usage.outputTokens;
  const partial = usage.reportedTasks < dispatches ? 'partial; ' : '';
  return `${number(usage.inputTokens)} input + ${number(usage.outputTokens)} output = ${number(total)} total (${partial}${coverage})`;
}

export function formatProgress(event) {
  if (event.type === 'rework.planned') return `Candidate rejected; planning authorized attempt ${event.nextAttempt}. Review and checks will use the new revision. Shared budgets remain in effect.`;
  if (event.type === 'preflight.started') return `Checking platform: ${event.platform} capability probe`;
  if (event.type === 'preflight.completed') return `Platform ready: ${event.platform} capability probe passed`;
  if (event.type === 'task.started') {
    const step = event.index && event.total ? `Step ${event.index}/${event.total}: ${stageLabel(event.stage)}\n` : '';
    const tools = event.tools ? `\nAvailable tools: ${event.tools.length ? event.tools.join(', ') : 'none'}` : '';
    const estimate = event.estimate ? `\nEstimated step time: ${formatEstimate(event.estimate)} (${event.estimate.basis})` : '';
    const deadline = Number.isFinite(event.deadlineAt) && Number.isFinite(event.startedAt)
      ? `\nEffective step deadline: ${formatDuration((event.deadlineAt - event.startedAt) / 1000)} (within the remaining run budget)` : '';
    return `${step}Running: ${event.stage} (${event.role})${event.attempt > 1 ? ` | attempt ${event.attempt}` : ''} | skills: ${event.skills.length ? event.skills.join(', ') : 'none'}${tools}${goals[event.stage] ? `\nGoal: ${goals[event.stage]}` : ''}${estimate}${deadline}`;
  }
  if (event.type === 'worker.started') {
    return `Worker started: ${event.role} | ${event.stage} turn ${event.turn} | ${event.platform}`;
  }
  if (event.type === 'worker.activity') {
    return activityLabels[event.activity] ? `Activity: ${event.stage} turn ${event.turn} | ${activityLabels[event.activity]}` : null;
  }
  if (event.type === 'worker.completed') {
    const turn = event.usage
      ? `${number(event.usage.input_tokens)} input + ${number(event.usage.output_tokens)} output = ${number(event.usage.input_tokens + event.usage.output_tokens)} total`
      : 'usage unavailable';
    return `Tokens: ${event.stage} turn ${event.turn} | ${turn}\nRun tokens so far: ${runUsage(event.totals, event.dispatches)}`;
  }
  if (event.type === 'execution.finished') {
    const stopped = ['failed', 'cancelled'].includes(event.status) && event.phase
      ? `\nStopped during ${event.phase}${event.stage ? `: ${event.stage} (${event.role})` : ''}.${event.phase === 'finalize' ? '' : ' No later steps were started.'}` : '';
    const pending = event.remainingStages?.length ? `\nNot run:\n${event.remainingStages.map((stage) => `  ${stageLabel(stage)}`).join('\n')}` : '';
    return `Run tokens (${event.status}): ${runUsage(event.totals, event.dispatches)}${stopped}${pending}`;
  }
  if (event.type === 'tool.started') {
    const action = event.mode === 'cached' ? 'Reading cached tool evidence' : 'Tool started';
    return `${action}: ${event.name} | ${event.stage} (${event.role})${event.turn ? ` turn ${event.turn}` : event.name === 'check.run' ? ' | automatic configured check' : ''}${event.target ? ` | target: ${JSON.stringify(event.target)}` : ''}`;
  }
  if (event.type === 'tool.completed') {
    return `Tool completed: ${event.name} | ${event.status ?? 'completed'}${event.mode === 'cached' ? ' | cached evidence; command was not rerun' : ''}`;
  }
  if (event.type === 'task.completed') {
    const elapsed = Number.isFinite(event.elapsedMs) ? ` | took ${formatDuration(event.elapsedMs / 1000)}` : '';
    const continuation = event.continued ? '\nPrerequisite gaps recorded; discovery continues.' : '';
    return `Step ${event.index}/${event.total} completed: ${stageLabel(event.stage)} | ${event.outcome}${elapsed}${continuation}\nArtifacts saved: ${event.artifacts.length ? event.artifacts.join(', ') : 'none'}\nConfigured checks: ${event.checks}`;
  }
  if (event.type === 'task.failed') {
    const elapsed = Number.isFinite(event.elapsedMs) ? ` | after ${formatDuration(event.elapsedMs / 1000)}` : '';
    return `Step ${event.index}/${event.total} ${event.status}: ${stageLabel(event.stage)} | ${event.phase}${elapsed}`;
  }
  if (event.type === 'integrations.discovered') {
    const summary = event.summary;
    return `Integration discovery (supplied scope): ${number(summary.integrationCount)} systems, ${number(summary.flowCount)} flows, ${number(summary.blockingActions)} blocking actions, ${number(summary.unknowns)} unknowns. Access and runtime statuses are supplied reports; live verification has not run.`;
  }
  return null;
}
