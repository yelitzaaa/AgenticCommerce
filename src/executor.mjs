import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { executionAdapter } from './platforms.mjs';
import { createCandidate } from './candidate.mjs';
import { collectContext } from './context.mjs';
import { requireValue } from './contracts.mjs';
import { digest, snapshotRepository } from './snapshot.mjs';
import { taskInput, validateResponse } from './worker-contract.mjs';
import { executeTool } from './tools.mjs';
import { toolLimit, toolRecord, usageSummary, validateCheckEvidence, validateToolRecord } from './tool-session.mjs';
import { integrationSummary, parseIntegrationRegister } from './integrations.mjs';
import { estimateExecution } from './timing.mjs';
import { attemptPrefix, candidatePrefix, candidateState, executionContract, executionTask, qualityGate, qualityOutcome, qualityPrefix } from './rework.mjs';

export async function executePlan(plan, directory, {
  worker, preflight, model, timeoutMs = 180000, stepTimeoutMs = 180000, signal, onProgress = () => {},
} = {}) {
  requireValue(plan.platform === plan.config.platform && plan.client === plan.platform && plan.domain === plan.config.domain, 'Plan selectors are inconsistent; generate a fresh plan.');
  requireValue(JSON.stringify(plan.executionContract) === JSON.stringify(executionContract), 'Execution contracts changed; generate a fresh plan.');
  const adapter = executionAdapter(plan.platform);
  worker ??= adapter.worker;
  preflight ??= adapter.preflight;
  requireValue(['planning', 'review', 'feature', 'fix'].includes(plan.config.workflow), 'Execution supports planning, review, and feature/fix patch proposals.');
  const proposing = ['feature', 'fix'].includes(plan.config.workflow);
  requireValue(plan.config.authorization.applicationChanges === proposing, 'Application-change authorization does not match the selected workflow.');
  requireValue(plan.snapshot, 'Execution currently requires a repository snapshot.');
  requireValue(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600000, 'Run deadline must be between 1 ms and 10 minutes.');
  requireValue(Number.isFinite(stepTimeoutMs) && stepTimeoutMs > 0 && stepTimeoutMs <= 600000, 'Step deadline must be between 1 ms and 10 minutes.');
  const executionRoot = path.join(directory, 'execution');
  mkdirSync(executionRoot, { mode: 0o700 }); // Exclusive: interrupted runs cannot silently launch again.
  const state = {
    version: 1, runId: plan.runId, planRevision: digest(JSON.stringify(plan)), platform: plan.platform, domain: plan.domain,
    executionStatus: 'running', qualityOutcome: 'not-assessed',
    budget: { ...plan.budget }, tasks: [], artifacts: [], events: [], candidates: [], qualityHistory: [],
    usage: { reportedTasks: 0, inputTokens: 0, outputTokens: 0 },
    limitations: [plan.config.checks?.length
      ? 'Configured checks use temporary scoped copies, without the full project runtime; the original checkout is not modified.'
      : 'Commands and tests were not executed; the original checkout is not modified.',
      ...(proposing ? ['File replacements remain unapplied proposals; scoped acceptance coverage does not establish delivery acceptance.'] : [])],
  };
  const persist = (type, details = {}) => {
    state.events.push({ sequence: state.events.length + 1, at: new Date().toISOString(), type, ...details });
    const temporary = path.join(executionRoot, 'state.pending.json');
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path.join(executionRoot, 'state.json'));
  };
  const immutable = (name, value) => writeFileSync(path.join(executionRoot, name), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const results = [];
  const started = Date.now();
  let active;
  let candidate;
  let current;
  let phase = 'context';
  const initialRoute = plan.waves.flat();
  const candidateStages = initialRoute.slice(initialRoute.indexOf('implement'));
  const route = initialRoute.map((id) => ({ id, attempt: 1 }));
  const remainingStages = () => route.filter(({ id, attempt }) => !state.tasks.some((task) => task.id === id && task.attempt === attempt)).map(({ id }) => id);
  let candidateChecks = [];
  const toolTarget = (call, input) => {
    if (['source.read', 'source.search'].includes(call.name)
      && input.context.files.some((file) => file.path === call.arguments?.path)) return { target: call.arguments.path };
    if (call.name === 'check.run' && plan.config.checks?.some((check) => check.id === call.arguments?.id)) return { target: call.arguments.id };
    return {};
  };
  persist('execution.started');
  try {
    const context = collectContext(plan);
    requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed while collecting worker context.');
    immutable('context.json', context);
    state.contextRevision = context.revision;
    const estimates = estimateExecution(plan, { context });
    phase = 'preflight';
    onProgress({ type: 'preflight.started', platform: plan.platform });
    const capabilities = await preflight({ model, signal });
    const { catalog, ...capabilityRecord } = capabilities;
    if (catalog) immutable('model-catalog.json', catalog);
    state.capabilities = capabilityRecord;
    persist('capabilities.verified');
    onProgress({ type: 'preflight.completed', platform: plan.platform });
    for (const [position, { id, attempt }] of route.entries()) {
      phase = 'task';
      const plannedTask = executionTask(plan.tasks.find((entry) => entry.id === id), attempt, state.quality);
      const stagePrefix = attemptPrefix(id, attempt);
      if (id === 'implement') candidateChecks = [];
      const taskStartedAt = Date.now();
      const taskDeadline = Math.min(started + timeoutMs, taskStartedAt + stepTimeoutMs);
      current = { stage: id, attempt, role: plannedTask.role, index: position + 1, total: route.length, platform: plan.platform,
        startedAt: taskStartedAt, deadlineAt: taskDeadline, estimate: estimates.steps.find((step) => step.stage === id) };
      requireValue(!signal?.aborted, 'Run was cancelled.');
      const remaining = timeoutMs - (Date.now() - started);
      requireValue(remaining > 0, 'Run exceeded its deadline.');
      requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches, 'Run exhausted its task-dispatch budget.');
      const priorToolCalls = state.tasks.filter((task) => task.id === id)
        .reduce((total, task) => total + task.turns.filter((turn) => turn.toolRevision).length, 0);
      const history = [], checks = [], usages = [], events = [];
      const nextInput = () => taskInput(plan, { ...plannedTask,
        budget: { ...state.budget, usedTaskDispatches: state.budget.usedTaskDispatches + 1, usedToolCalls: priorToolCalls + history.length } },
      candidate?.context ?? context, results, candidate, history, checks);
      active = { id, taskId: plannedTask.taskId, attempt, executionStatus: 'running', turns: [] };
      state.tasks.push(active);
      persist('task.started', { taskId: plannedTask.taskId });
      const checksInput = nextInput();
      onProgress({ type: 'task.started', ...current, skills: checksInput.skills.map(({ id: skillId }) => skillId),
        tools: checksInput.tools.map(({ name }) => name) });
      if (checksInput.tools.some(({ name }) => name === 'check.run')) {
        for (const check of plan.config.checks) {
          const call = { name: 'check.run', arguments: { id: check.id } };
          phase = 'tool';
          const progress = { ...current, name: call.name, mode: 'execute', ...toolTarget(call, checksInput) };
          onProgress({ type: 'tool.started', ...progress });
          const output = await executeTool(call, { input: checksInput, config: plan.config,
            timeoutMs: Math.max(1, taskDeadline - Date.now()), signal });
          checks.push(toolRecord(checksInput, call, output));
          onProgress({ type: 'tool.completed', ...progress, status: output.output.status ?? output.status });
          phase = 'task';
        }
      }
      validateCheckEvidence(checks, checksInput, plan.config);
      immutable(`${stagePrefix}.checks.json`, checks);
      if (id === 'validate') candidateChecks = checks;
      active.checkEvidenceRevision = digest(JSON.stringify(checks));
      let input, result;
      for (let round = 1; ; round++) {
        requireValue(!signal?.aborted, 'Run was cancelled.');
        requireValue(Date.now() < taskDeadline, 'Task exceeded its deadline across worker and tool turns.');
        requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches, 'Run exhausted its task-dispatch budget.');
        input = nextInput();
        const prefix = `${stagePrefix}.turn-${round}`;
        immutable(`${prefix}.input.json`, input);
        const turn = { round, inputRevision: input.inputRevision, responseRevision: null, toolRevision: null };
        active.turns.push(turn);
        active.inputRevision = input.inputRevision;
        state.budget.usedTaskDispatches++;
        persist('worker.started', { taskId: plannedTask.taskId, round });
        phase = 'worker';
        onProgress({ type: 'worker.started', ...current, turn: round });
        let acceptingActivity = true;
        const activities = new Set();
        let response;
        try {
          response = await worker(input, { capabilities, timeoutMs: taskDeadline - Date.now(), signal,
            onActivity: (event) => {
              const activity = event?.activity;
              if (!acceptingActivity || signal?.aborted || activities.has(activity)
                || !['session-started', 'response-started', 'response-received'].includes(activity)) return;
              activities.add(activity);
              onProgress({ type: 'worker.activity', ...current, turn: round, activity });
            } });
        } finally { acceptingActivity = false; }
        requireValue(!signal?.aborted, 'Run was cancelled.');
        requireValue(Date.now() < taskDeadline, 'Task exceeded its deadline across worker and tool turns.');
        result = validateResponse(response.result, input);
        const savedResponse = { result, usage: response.usage ?? null };
        immutable(`${prefix}.response.json`, savedResponse);
        immutable(`${prefix}.events.json`, response.events ?? []);
        turn.responseRevision = digest(JSON.stringify(savedResponse));
        usages.push(savedResponse.usage);
        events.push(...(response.events ?? []));
        if (usageSummary([savedResponse.usage])) {
          state.usage.reportedTasks++;
          state.usage.inputTokens += savedResponse.usage.input_tokens;
          state.usage.outputTokens += savedResponse.usage.output_tokens;
        }
        onProgress({ type: 'worker.completed', ...current, turn: round,
          usage: usageSummary([savedResponse.usage]), totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
        phase = 'task';
        if (result.kind !== 'tool') break;
        requireValue(priorToolCalls + history.length < toolLimit(plan.config), 'Task exhausted its tool-call budget across revision attempts.');
        requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches,
          'No dispatch budget remains to consume a tool result.');
        requireValue(!signal?.aborted && Date.now() < taskDeadline, 'Task was cancelled or exceeded its tool deadline.');
        phase = 'tool';
        const progress = { ...current, turn: round, name: result.call.name,
          mode: result.call.name === 'check.run' ? 'cached' : 'execute', ...toolTarget(result.call, input) };
        onProgress({ type: 'tool.started', ...progress });
        const output = result.call.name === 'check.run'
          ? checks.find((entry) => entry.call.arguments.id === result.call.arguments.id)?.output
          : await executeTool(result.call, { input, config: plan.config, timeoutMs: taskDeadline - Date.now(), signal });
        requireValue(output, 'Requested check is not configured for this task.');
        const record = toolRecord(input, result.call, output);
        // Validate cached check arguments through the same broker contract, without rerunning commands.
        if (result.call.name === 'check.run') validateToolRecord(record, input, plan.config);
        immutable(`${prefix}.tool.json`, record);
        history.push(record); turn.toolRevision = record.revision;
        persist('tool.completed', { taskId: plannedTask.taskId, name: result.call.name, revision: record.revision });
        onProgress({ type: 'tool.completed', ...progress, status: output.output.status ?? output.status });
        phase = 'task';
      }
      immutable(`${stagePrefix}.input.json`, input);
      if (id === 'implement' && result.outcome !== 'blocked') {
        requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed before candidate creation; results are stale.');
        candidate = createCandidate(plan, context, result.changes, candidate);
        requireValue(!state.candidates.some((entry) => entry.revision === candidate.revision), 'Rework must produce a new candidate revision.');
        const { patch, ...record } = candidate;
        immutable(`${candidatePrefix(attempt)}.json`, record);
        const patchFile = path.join(executionRoot, `${candidatePrefix(attempt)}.patch`);
        writeFileSync(patchFile, patch, { flag: 'wx', mode: 0o600 });
        state.candidate = candidateState(candidate, executionRoot, attempt);
        state.candidates.push(state.candidate);
        persist('candidate.proposed', { candidateRevision: candidate.revision });
      }
      const artifact = { stage: id, ...result, usage: usageSummary(usages) };
      immutable(`${stagePrefix}.result.json`, artifact);
      immutable(`${stagePrefix}.events.json`, events);
      results.push(artifact);
      active.executionStatus = 'completed';
      active.outcome = result.outcome;
      active.resultRevision = digest(JSON.stringify(artifact));
      active.usage = artifact.usage;
      const checksFailed = checks.some((record) => record.output.output.status !== 'passed');
      active.checkStatus = checks.length ? (checksFailed ? 'failed' : 'passed') : 'not-run';
      // Validated planning artifacts can carry unresolved prerequisites into later analysis.
      const continued = plan.config.workflow === 'planning' && result.outcome === 'blocked' && !checksFailed;
      const register = result.artifacts.find(({ type }) => type === 'integration-register');
      if (register) {
        state.integrations = integrationSummary(parseIntegrationRegister(register.content, input));
      }
      for (const output of result.artifacts) state.artifacts.push({ id: `${stagePrefix}/${output.type}`, type: output.type, revision: digest(JSON.stringify(output)), owner: plannedTask.taskId });
      persist('task.completed', { taskId: plannedTask.taskId, ...(continued ? { continued: true } : {}) });
      onProgress({ type: 'task.completed', ...current, outcome: result.outcome,
        artifacts: result.artifacts.map(({ type }) => type), checks: active.checkStatus,
        ...(continued ? { continued: true } : {}),
        elapsedMs: Math.max(0, Date.now() - current.startedAt) });
      active = null;
      if (register) onProgress({ type: 'integrations.discovered', summary: structuredClone(state.integrations) });
      const checkBlocked = checks.some((record) => record.output.output.status === 'blocked');
      if ((result.outcome === 'blocked' && !continued) || checkBlocked || (checksFailed && plan.budget.maxReworkRounds === 0)) {
        state.executionStatus = 'blocked'; state.qualityOutcome = 'blocked';
        break;
      }
      if (proposing && id === candidateStages.at(-1)) {
        state.quality = qualityGate(plan, attempt, candidate, results, candidateChecks, state.quality);
        immutable(`${qualityPrefix(attempt)}.json`, state.quality);
        state.qualityHistory.push(state.quality);
        persist('candidate.assessed', { candidateRevision: candidate.revision, attempt, status: state.quality.status });
        if (state.quality.retryable && attempt <= plan.budget.maxReworkRounds) {
          route.push(...candidateStages.map((stage) => ({ id: stage, attempt: attempt + 1 })));
          persist('rework.planned', { candidateRevision: candidate.revision, attempt: attempt + 1 });
          onProgress({ type: 'rework.planned', ...current, nextAttempt: attempt + 1 });
        } else if (state.quality.status !== 'ready' && plan.budget.maxReworkRounds > 0) {
          state.executionStatus = 'blocked'; state.qualityOutcome = 'blocked';
          break;
        }
      }
    }
    phase = 'finalize';
    requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed during execution; results are stale.');
    if (state.executionStatus === 'running') {
      state.executionStatus = 'completed';
      state.qualityOutcome = qualityOutcome(results, state.quality);
    }
    persist('execution.finished');
    onProgress({ type: 'execution.finished', ...current, status: state.executionStatus, remainingStages: remainingStages(),
      totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
    return { ...state, directory: executionRoot };
  } catch (error) {
    if (active) active.executionStatus = 'failed';
    state.executionStatus = signal?.aborted ? 'cancelled' : 'failed';
    state.qualityOutcome = 'not-assessed';
    state.error = error.message;
    persist('execution.failed');
    if (active) onProgress({ type: 'task.failed', ...current, phase, status: state.executionStatus,
      elapsedMs: Math.max(0, Date.now() - current.startedAt) });
    onProgress({ type: 'execution.finished', ...current, phase, status: state.executionStatus, remainingStages: remainingStages(),
      totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
    throw new Error(`${error.message}\nRun state: ${path.join(executionRoot, 'state.json')}`, { cause: error });
  }
}
