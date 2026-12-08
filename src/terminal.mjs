const number = (value) => value.toLocaleString('en-US');

function runUsage(usage, dispatches) {
  const coverage = `${usage.reportedTasks}/${dispatches} turns reported`;
  if (!usage.reportedTasks) return `unavailable (${coverage})`;
  const total = usage.inputTokens + usage.outputTokens;
  const partial = usage.reportedTasks < dispatches ? 'partial; ' : '';
  return `${number(usage.inputTokens)} input + ${number(usage.outputTokens)} output = ${number(total)} total (${partial}${coverage})`;
}

export function formatProgress(event) {
  if (event.type === 'task.started') {
    return `Running: ${event.stage} (${event.role}) | skills: ${event.skills.length ? event.skills.join(', ') : 'none'}`;
  }
  if (event.type === 'worker.completed') {
    const turn = event.usage
      ? `${number(event.usage.input_tokens)} input + ${number(event.usage.output_tokens)} output = ${number(event.usage.input_tokens + event.usage.output_tokens)} total`
      : 'usage unavailable';
    return `Tokens: ${event.stage} turn ${event.turn} | ${turn}\nRun tokens so far: ${runUsage(event.totals, event.dispatches)}`;
  }
  if (event.type === 'execution.finished') {
    return `Run tokens (${event.status}): ${runUsage(event.totals, event.dispatches)}`;
  }
  if (event.type === 'integrations.discovered') {
    const summary = event.summary;
    return `Integration discovery (supplied scope): ${number(summary.integrationCount)} systems, ${number(summary.flowCount)} flows, ${number(summary.blockingActions)} blocking actions, ${number(summary.unknowns)} unknowns. Access and runtime statuses are supplied reports; live verification has not run.`;
  }
  return null;
}
