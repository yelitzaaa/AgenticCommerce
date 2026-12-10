import { activityLabels, formatDuration, formatEstimate, formatProgress, stageLabel } from './terminal.mjs';

const shortStages = { profile: 'Discovery', 'architecture-audit': 'Architecture audit' };
const phases = {
  'session-started': 'session started',
  'response-started': 'waiting for result',
  'response-received': 'response received',
};
const number = (value) => value.toLocaleString('en-US');
const step = (event) => `STEP ${event.index}/${event.total}`;

/** Present execution events without changing their timing or meaning. */
export function createExecutionDisplay({ ui, platform, compact = false, animate = true }) {
  let current = null;
  const line = (text) => { ui.stopLoading(); ui.progress(`${text}\n`); };
  const loading = (event, phase) => ui.startLoading(
    `${step(event)} · ${shortStages[event.stage] ?? stageLabel(event.stage)} · ${phase}`,
    { startedAt: event.startedAt ?? current?.startedAt });

  function onProgress(event) {
    if (!compact) {
      ui.stopLoading();
      const text = formatProgress(event);
      if (text) ui.progress(`${text}\n`);
      if (event.type === 'preflight.started') ui.startLoading(`Checking ${platform} capabilities`);
      else if (event.type === 'worker.started') ui.startLoading(`${event.index}/${event.total} ${stageLabel(event.stage)} | waiting for ${platform}`, { startedAt: event.startedAt });
      else if (event.type === 'worker.activity' && activityLabels[event.activity]) ui.startLoading(`${event.index}/${event.total} ${stageLabel(event.stage)} | ${activityLabels[event.activity]}`, { startedAt: event.startedAt });
      else if (event.type === 'tool.started') ui.startLoading(`${stageLabel(event.stage)} | ${event.name}${event.mode === 'cached' ? ' (saved check evidence)' : ''}`, { startedAt: event.startedAt });
      return;
    }

    if (event.type === 'preflight.started') {
      line(`Checking platform: ${event.platform}`);
      ui.startLoading(`Preparing ${event.platform} · capability check`);
    } else if (event.type === 'preflight.completed') {
      line(`Platform ready: ${event.platform}\n`);
    } else if (event.type === 'task.started') {
      current = event;
      ui.stopLoading();
      ui.progress('\n');
      const timing = [event.estimate ? `Estimate ${formatEstimate(event.estimate)} (rough)` : null,
        Number.isFinite(event.deadlineAt) && Number.isFinite(event.startedAt)
          ? `Deadline ${formatDuration((event.deadlineAt - event.startedAt) / 1000)}` : null].filter(Boolean);
      ui.panel(`${step(event)} · RUNNING`, [stageLabel(event.stage),
        ...(event.attempt > 1 ? [`Candidate attempt ${event.attempt}`] : []),
        `Worker: ${event.role} · ${event.platform ?? platform}`, ...(timing.length ? [timing.join(' · ')] : [])], { stream: 'error' });
    } else if (event.type === 'worker.started') {
      line(`  Worker turn ${event.turn}`);
      loading(event, `turn ${event.turn} · waiting for ${event.platform ?? platform}`);
    } else if (event.type === 'worker.activity' && phases[event.activity]) {
      if (!animate) line(`  Turn ${event.turn} · ${phases[event.activity]}`);
      loading(event, `turn ${event.turn} · ${phases[event.activity]}`);
    } else if (event.type === 'tool.started') {
      line(`  Tool: ${event.name}${event.target ? ` → ${JSON.stringify(event.target)}` : ''}${event.mode === 'cached' ? ' (cached evidence)' : ''}`);
      loading(event, `${event.name}${event.mode === 'cached' ? ' · cached evidence' : ''}`);
    } else if (event.type === 'tool.completed') {
      line(`    ${event.name}: ${event.status ?? 'completed'}${event.mode === 'cached' ? ' · command not rerun' : ''}`);
      loading(event, 'tool returned');
    } else if (event.type === 'worker.completed') {
      const usage = event.usage;
      line(`  Tokens · turn ${event.turn}: ${usage
        ? `${number(usage.input_tokens)} input + ${number(usage.output_tokens)} output = ${number(usage.input_tokens + usage.output_tokens)} total`
        : 'unavailable'}`);
    } else if (event.type === 'task.completed') {
      const outcome = event.continued ? 'COMPLETED · prerequisite gaps'
        : event.outcome === 'blocked' ? 'BLOCKED' : `COMPLETED · ${event.outcome}`;
      line(`  ${step(event)} ${outcome}${Number.isFinite(event.elapsedMs) ? ` · ${formatDuration(event.elapsedMs / 1000)}` : ''}\n`
        + (event.continued ? '  Discovery continues; prerequisites remain unresolved.\n' : '')
        + `  Saved: ${event.artifacts.length ? event.artifacts.join(', ') : 'no artifacts'}\n  Checks: ${event.checks}\n`);
      current = null;
    } else if (event.type === 'task.failed') {
      line(`  ${step(event)} ${event.status.toUpperCase()} · ${event.phase}${Number.isFinite(event.elapsedMs) ? ` · after ${formatDuration(event.elapsedMs / 1000)}` : ''}\n`);
      current = null;
    } else if (event.type === 'integrations.discovered' || event.type === 'rework.planned') {
      line(`  ${formatProgress(event)}`);
    } else if (event.type === 'execution.finished') {
      // Retain exact coverage, stop reason and pending steps, including partial usage.
      ui.stopLoading();
      ui.progress('\n');
      ui.panel(`RUN ${event.status.toUpperCase()}`, formatProgress(event).split('\n'), { stream: 'error' });
      current = null;
    }
  }

  return { onProgress };
}
