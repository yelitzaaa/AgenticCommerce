import { lstatSync } from 'node:fs';
import path from 'node:path';
import { requireValue } from './contracts.mjs';

export const DEFAULT_STEP_TIMEOUT_MS = 180000;
const basis = 'rough estimate; uncalibrated';
const sensitive = /(^|\/)(\.git|\.codex|\.env(?:\..*)?|auth\.json|env\.php|credentials(?:\..*)?|secrets?)(\/|$)|\.(pem|key|p12|pfx)$/i;
const ranges = Object.freeze({
  profile: [60, 150], requirements: [30, 90], design: [45, 120], backlog: [30, 90],
  reproduce: [30, 90], investigate: [45, 120], implement: [60, 180], review: [45, 120],
  validate: [45, 120], security: [45, 120], summary: [20, 60], 'architecture-audit': [45, 120],
});
const roleRanges = Object.freeze({
  orchestrator: ranges.profile, 'business-analyst': ranges.requirements,
  'technical-architect': ranges.design, 'project-manager': ranges.backlog,
  developer: ranges.implement, 'code-reviewer': ranges.review, qa: ranges.validate,
  security: ranges.security,
});

function scopeMetadata(plan, context) {
  const names = [...new Set(plan.config.scope.paths.map((name) => path.posix.normalize(name)))];
  let bytes = 0, measured = 0;
  for (const name of names) {
    if (name === '.' || name.startsWith('/') || name.split('/').includes('..')
      || name.includes('\\') || name.includes('\0') || sensitive.test(name)) continue;
    if (context) {
      const file = context.files?.find((entry) => entry.path === name);
      if (typeof file?.content === 'string') { bytes += Buffer.byteLength(file.content, 'utf8'); measured++; }
      continue;
    }
    // Estimate source size from metadata only. Never read file bodies or follow scoped symlinks.
    if (!plan.snapshot?.root) continue;
    try {
      let current = plan.snapshot.root;
      const root = lstatSync(current);
      if (!root.isDirectory() || root.isSymbolicLink()) continue;
      let stat;
      for (const component of name.split('/')) {
        current = path.join(current, component);
        stat = lstatSync(current);
        if (stat.isSymbolicLink()) { stat = null; break; }
      }
      if (stat?.isFile() && Number.isSafeInteger(stat.size) && stat.size >= 0) {
        bytes += stat.size; measured++;
      }
    } catch { /* Missing or unsafe scope remains unknown; execution validates its own context. */ }
  }
  return { files: names.length, bytes: measured === names.length ? bytes : null,
    bytesAvailable: measured === names.length };
}

export function estimateExecution(plan, { context } = {}) {
  const scope = scopeMetadata(plan, context);
  const route = plan.waves?.flat() ?? plan.tasks.map(({ id }) => id);
  // Broad source-size adjustment, not a token estimate or a measured model-speed claim.
  const scale = 1 + Math.min(1, (scope.bytes ?? 0) / (64 * 1024))
    + Math.min(0.5, Math.max(0, scope.files - 4) * 0.025);
  const steps = route.map((stage) => {
    const task = plan.tasks.find(({ id }) => id === stage);
    const [minimum, maximum] = ranges[stage] ?? roleRanges[task?.role] ?? [45, 120];
    return { stage, role: task?.role, minSeconds: Math.floor(minimum * scale / 5) * 5,
      maxSeconds: Math.ceil(maximum * scale / 5) * 5, basis, samples: 0 };
  });
  const preflight = { minSeconds: 5, maxSeconds: 20, basis };
  return { steps, scope, preflight, basis,
    totalMinSeconds: preflight.minSeconds + steps.reduce((total, step) => total + step.minSeconds, 0),
    totalMaxSeconds: preflight.maxSeconds + steps.reduce((total, step) => total + step.maxSeconds, 0),
    assumptions: ['Sequential steps; source scope size and stage type only.',
      'No completed-run timing calibration; failed, cancelled and timed-out runs are not completion samples.',
      'Provider latency, broker continuations, output length and configured checks can exceed these ranges.',
      'Estimates are independent of enforced run and step deadlines.'] };
}

export function stepTiming(plan, { runTimeoutMs, stepTimeoutMs = DEFAULT_STEP_TIMEOUT_MS, context } = {}) {
  requireValue(Number.isFinite(runTimeoutMs) && runTimeoutMs > 0 && runTimeoutMs <= 600000,
    'Run deadline must be between 1 ms and 10 minutes.');
  requireValue(Number.isFinite(stepTimeoutMs) && stepTimeoutMs > 0 && stepTimeoutMs <= 600000,
    'Step deadline must be between 1 ms and 10 minutes.');
  const estimate = estimateExecution(plan, { context });
  return { ...estimate, runTimeoutMs, stepTimeoutMs,
    runBudgetLimited: runTimeoutMs < estimate.totalMaxSeconds * 1000,
    stepBudgetLimited: estimate.steps.some(({ maxSeconds }) => maxSeconds * 1000 > Math.min(stepTimeoutMs, runTimeoutMs)) };
}
