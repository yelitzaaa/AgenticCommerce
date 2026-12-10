import { requireValue } from './contracts.mjs';
import { digest } from './snapshot.mjs';
import { executeContextTool, validateCheckResult } from './tools.mjs';
import { taskInput, validateResponse } from './worker-contract.mjs';
import { attemptPrefix } from './rework.mjs';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const toolLimit = (config) => config.budget.maxToolCallsPerTask ?? 3;

export function toolRecord(input, call, output) {
  const body = { inputRevision: input.inputRevision, call, output };
  return { ...body, revision: digest(JSON.stringify(body)) };
}

export function validateToolRecord(record, input, config) {
  requireValue(record && equal(Object.keys(record).sort(), ['call', 'inputRevision', 'output', 'revision'])
    && record.inputRevision === input.inputRevision
    && equal(record, toolRecord(input, record.call, record.output)), 'Saved tool record changed.');
  if (record.call.name === 'check.run') validateCheckResult(record.output, record.call, { input, config });
  else requireValue(equal(record.output, executeContextTool(record.call, { input, config })), 'Saved source or patch tool output changed.');
  return record;
}

export function validateCheckEvidence(evidence, input, config) {
  const expected = input.tools.some(({ name }) => name === 'check.run') ? config.checks : [];
  requireValue(Array.isArray(evidence) && evidence.length === expected.length, 'Configured check evidence is missing or unexpected.');
  for (const [index, record] of evidence.entries()) {
    requireValue(equal(record.call, { name: 'check.run', arguments: { id: expected[index].id } }), 'Configured check order or identity changed.');
    validateToolRecord(record, input, config);
  }
  return evidence;
}

export function usageSummary(usages) {
  const complete = usages.every((usage) => Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens >= 0
    && Number.isSafeInteger(usage?.output_tokens) && usage.output_tokens >= 0);
  return complete ? { input_tokens: usages.reduce((sum, usage) => sum + usage.input_tokens, 0),
    output_tokens: usages.reduce((sum, usage) => sum + usage.output_tokens, 0) } : null;
}

// Replay the exact saved broker transcript without invoking a worker or command.
export function replayTaskSession({ plan, task, context, results, candidate, accepted, read, usedDispatches, usedToolCalls = 0 }) {
  const stagePrefix = attemptPrefix(task.id, task.attempt);
  const checksInput = taskInput(plan, { ...task, budget: { ...plan.budget, usedTaskDispatches: usedDispatches + 1, usedToolCalls } }, context, results, candidate);
  const checks = read(`${stagePrefix}.checks.json`);
  validateCheckEvidence(checks, checksInput, plan.config);
  requireValue(accepted.checkEvidenceRevision === digest(JSON.stringify(checks)) && Array.isArray(accepted.turns)
    && accepted.turns.length >= 1 && accepted.turns.length <= toolLimit(plan.config) - usedToolCalls + 1, 'Saved task tool turns or check evidence changed.');
  const history = [], usages = [];
  let finalInput, finalResult;
  for (const [index, turn] of accepted.turns.entries()) {
    const dispatch = usedDispatches + index + 1;
    requireValue(dispatch <= plan.budget.maxTaskDispatches, 'Saved tool turns exceed the dispatch budget.');
    const input = taskInput(plan, { ...task, budget: { ...plan.budget, usedTaskDispatches: dispatch, usedToolCalls: usedToolCalls + history.length } }, context, results, candidate, history, checks);
    const prefix = `${stagePrefix}.turn-${index + 1}`;
    const response = read(`${prefix}.response.json`);
    requireValue(turn.round === index + 1 && turn.inputRevision === input.inputRevision
      && equal(read(`${prefix}.input.json`), input) && turn.responseRevision === digest(JSON.stringify(response)), 'Saved tool-turn input or response changed.');
    const parsed = validateResponse(response.result, input);
    usages.push(response.usage ?? null);
    if (parsed.kind === 'tool') {
      requireValue(index < accepted.turns.length - 1 && history.length + usedToolCalls < toolLimit(plan.config), 'Tool request has no final response or exceeds its budget.');
      const record = read(`${prefix}.tool.json`);
      requireValue(equal(record.call, parsed.call) && turn.toolRevision === record.revision, 'Saved tool request changed.');
      validateToolRecord(record, input, plan.config);
      if (parsed.call.name === 'check.run') {
        requireValue(equal(record.output, checks.find((entry) => entry.call.arguments.id === parsed.call.arguments.id)?.output), 'A check was rerun or its recorded result changed.');
      }
      history.push(record);
    } else {
      requireValue(index === accepted.turns.length - 1 && turn.toolRevision === null, 'A final response has extra tool turns.');
      finalInput = input; finalResult = parsed;
    }
  }
  requireValue(finalInput, 'A task requires a final result.');
  return { input: finalInput, result: finalResult, checks, toolCalls: history.length, usage: usageSummary(usages), dispatches: accepted.turns.length,
    reportedTurns: usages.filter((usage) => usageSummary([usage])).length,
    inputTokens: usages.reduce((sum, usage) => sum + (usageSummary([usage])?.input_tokens ?? 0), 0),
    outputTokens: usages.reduce((sum, usage) => sum + (usageSummary([usage])?.output_tokens ?? 0), 0) };
}
