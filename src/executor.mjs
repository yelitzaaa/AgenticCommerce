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

export async function executePlan(plan, directory, {
  worker, preflight, model, timeoutMs = 180000, signal, onProgress = () => {},
} = {}) {
  requireValue(plan.platform === plan.config.platform && plan.client === plan.platform && plan.domain === plan.config.domain, 'Plan selectors are inconsistent; generate a fresh plan.');
  const adapter = executionAdapter(plan.platform);
  worker ??= adapter.worker;
  preflight ??= adapter.preflight;
  requireValue(['planning', 'review', 'feature', 'fix'].includes(plan.config.workflow), 'Execution supports planning, review, and feature/fix patch proposals.');
  const proposing = ['feature', 'fix'].includes(plan.config.workflow);
  requireValue(plan.config.authorization.applicationChanges === proposing, 'Application-change authorization does not match the selected workflow.');
  requireValue(plan.snapshot, 'Execution currently requires a repository snapshot.');
  requireValue(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600000, 'Run deadline must be between 1 ms and 10 minutes.');
  const executionRoot = path.join(directory, 'execution');
  mkdirSync(executionRoot, { mode: 0o700 }); // Exclusive: interrupted runs cannot silently launch again.
  const state = {
    version: 1, runId: plan.runId, planRevision: digest(JSON.stringify(plan)), platform: plan.platform, domain: plan.domain,
    executionStatus: 'running', qualityOutcome: 'not-assessed',
    budget: { ...plan.budget }, tasks: [], artifacts: [], events: [],
    usage: { reportedTasks: 0, inputTokens: 0, outputTokens: 0 },
    limitations: [plan.config.checks?.length
      ? 'Configured checks use temporary scoped copies, without the full project runtime; the original checkout is not modified.'
      : 'Commands and tests were not executed; the original checkout is not modified.',
      ...(proposing ? ['File replacements are proposals saved as a patch; delivery acceptance and automatic rework are unavailable.'] : [])],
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
  persist('execution.started');
  try {
    const context = collectContext(plan);
    requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed while collecting worker context.');
    immutable('context.json', context);
    state.contextRevision = context.revision;
    const capabilities = await preflight({ model, signal });
    const { catalog, ...capabilityRecord } = capabilities;
    if (catalog) immutable('model-catalog.json', catalog);
    state.capabilities = capabilityRecord;
    persist('capabilities.verified');
    for (const id of plan.waves.flat()) {
      requireValue(!signal?.aborted, 'Run was cancelled.');
      const remaining = timeoutMs - (Date.now() - started);
      requireValue(remaining > 0, 'Run exceeded its deadline.');
      requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches, 'Run exhausted its task-dispatch budget.');
      const plannedTask = plan.tasks.find((entry) => entry.id === id);
      const taskDeadline = Math.min(started + timeoutMs, Date.now() + 60000);
      const history = [], checks = [], usages = [], events = [];
      const nextInput = () => taskInput(plan, { ...plannedTask,
        budget: { ...state.budget, usedTaskDispatches: state.budget.usedTaskDispatches + 1 } },
      candidate?.context ?? context, results, candidate, history, checks);
      active = { id, taskId: plannedTask.taskId, attempt: 1, executionStatus: 'running', turns: [] };
      state.tasks.push(active);
      persist('task.started', { taskId: plannedTask.taskId });
      const checksInput = nextInput();
      onProgress({ type: 'task.started', stage: id, role: plannedTask.role, skills: checksInput.skills.map(({ id: skillId }) => skillId) });
      if (checksInput.tools.some(({ name }) => name === 'check.run')) {
        for (const check of plan.config.checks) {
          const call = { name: 'check.run', arguments: { id: check.id } };
          const output = await executeTool(call, { input: checksInput, config: plan.config,
            timeoutMs: Math.max(1, taskDeadline - Date.now()), signal });
          checks.push(toolRecord(checksInput, call, output));
        }
      }
      validateCheckEvidence(checks, checksInput, plan.config);
      immutable(`${id}.checks.json`, checks);
      active.checkEvidenceRevision = digest(JSON.stringify(checks));
      let input, result;
      for (let round = 1; ; round++) {
        requireValue(!signal?.aborted, 'Run was cancelled.');
        requireValue(Date.now() < taskDeadline, 'Task exceeded its deadline across worker and tool turns.');
        requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches, 'Run exhausted its task-dispatch budget.');
        input = nextInput();
        const prefix = `${id}.turn-${round}`;
        immutable(`${prefix}.input.json`, input);
        const turn = { round, inputRevision: input.inputRevision, responseRevision: null, toolRevision: null };
        active.turns.push(turn);
        active.inputRevision = input.inputRevision;
        state.budget.usedTaskDispatches++;
        persist('worker.started', { taskId: plannedTask.taskId, round });
        const response = await worker(input, { capabilities, timeoutMs: taskDeadline - Date.now(), signal });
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
        onProgress({ type: 'worker.completed', stage: id, role: plannedTask.role, turn: round,
          usage: usageSummary([savedResponse.usage]), totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
        if (result.kind !== 'tool') break;
        requireValue(history.length < toolLimit(plan.config), 'Task exhausted its tool-call budget.');
        requireValue(state.budget.usedTaskDispatches < state.budget.maxTaskDispatches,
          'No dispatch budget remains to consume a tool result.');
        requireValue(!signal?.aborted && Date.now() < taskDeadline, 'Task was cancelled or exceeded its tool deadline.');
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
      }
      immutable(`${id}.input.json`, input);
      if (id === 'implement' && result.outcome !== 'blocked') {
        requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed before candidate creation; results are stale.');
        candidate = createCandidate(plan, context, result.changes);
        const { patch, ...record } = candidate;
        immutable('candidate.json', record);
        const patchFile = path.join(executionRoot, 'candidate.patch');
        writeFileSync(patchFile, patch, { flag: 'wx', mode: 0o600 });
        state.candidate = { revision: candidate.revision, baseSnapshot: candidate.baseSnapshot,
          contextRevision: candidate.context.revision, changedPaths: candidate.changes.map((change) => change.path),
          status: 'proposed', patch: patchFile, patchRevision: digest(patch) };
        persist('candidate.proposed', { candidateRevision: candidate.revision });
      }
      const artifact = { stage: id, ...result, usage: usageSummary(usages) };
      immutable(`${id}.result.json`, artifact);
      immutable(`${id}.events.json`, events);
      results.push(artifact);
      active.executionStatus = 'completed';
      active.outcome = result.outcome;
      active.resultRevision = digest(JSON.stringify(artifact));
      active.usage = artifact.usage;
      const checksFailed = checks.some((record) => record.output.output.status !== 'passed');
      active.checkStatus = checks.length ? (checksFailed ? 'failed' : 'passed') : 'not-run';
      const register = result.artifacts.find(({ type }) => type === 'integration-register');
      if (register) {
        state.integrations = integrationSummary(parseIntegrationRegister(register.content, input));
      }
      for (const output of result.artifacts) state.artifacts.push({ id: `${id}/${output.type}`, type: output.type, revision: digest(JSON.stringify(output)), owner: plannedTask.taskId });
      persist('task.completed', { taskId: plannedTask.taskId });
      active = null;
      if (register) onProgress({ type: 'integrations.discovered', summary: structuredClone(state.integrations) });
      if (result.outcome === 'blocked' || checksFailed) {
        state.executionStatus = 'blocked'; state.qualityOutcome = 'blocked';
        break;
      }
    }
    requireValue(snapshotRepository(plan.snapshot.root).identity === plan.snapshot.identity, 'Repository changed during execution; results are stale.');
    if (state.executionStatus === 'running') {
      state.executionStatus = 'completed';
      state.qualityOutcome = results.some((result) => result.findings.length) ? 'findings' : 'limited';
    }
    persist('execution.finished');
    onProgress({ type: 'execution.finished', status: state.executionStatus, totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
    return { ...state, directory: executionRoot };
  } catch (error) {
    if (active) active.executionStatus = 'failed';
    state.executionStatus = signal?.aborted ? 'cancelled' : 'failed';
    state.qualityOutcome = 'not-assessed';
    state.error = error.message;
    persist('execution.failed');
    onProgress({ type: 'execution.finished', status: state.executionStatus, totals: { ...state.usage }, dispatches: state.budget.usedTaskDispatches });
    throw new Error(`${error.message}\nRun state: ${path.join(executionRoot, 'state.json')}`, { cause: error });
  }
}
