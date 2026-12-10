#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resolveConfig } from '../src/contracts.mjs';
import { applyCandidate } from '../src/apply.mjs';
import { requireCopilotAuthentication } from '../src/copilot.mjs';
import { requireClaudeAuthentication } from '../src/claude.mjs';
import { executePlan } from '../src/executor.mjs';
import { createPlan } from '../src/planner.mjs';
import { snapshotRepository } from '../src/snapshot.mjs';
import { inspectPlan, savePlan } from '../src/store.mjs';
import { skillCatalog } from '../src/skills.mjs';
import { toolCatalog } from '../src/tools.mjs';
import { formatExecutionPlan, formatProgress } from '../src/terminal.mjs';
import { DEFAULT_STEP_TIMEOUT_MS, stepTiming } from '../src/timing.mjs';

const help = `AgenticCommerce — Commerce developer workflows

  node bin/agentic-commerce.mjs plan <request.json> [--repo <directory>] [--save]
  node bin/agentic-commerce.mjs inspect <saved-run-directory>
  node bin/agentic-commerce.mjs apply <saved-run-directory> [--check]
  node bin/agentic-commerce.mjs run <request.json> --repo <directory> [--model <id>] [--timeout-seconds 180]
  node bin/agentic-commerce.mjs skills|tools [--domain generic|adobe-commerce] [--platform codex|copilot|claude]

plan/run: --domain generic|adobe-commerce --platform codex|copilot|claude
plan/run: --skill <built-in-skill-id> (repeatable; overrides request skills)
CLI selectors override request JSON. Defaults: generic domain, codex platform.
All platforms share skills/tools for planning/review and feature/fix patch proposals.
Copilot's authenticated service validation is pending; see README.md for its initial profile.
Claude Code support is experimental; native and authenticated validation is pending.

Plans print JSON to stdout. --save also stores an immutable initial run under
the target repository's Git directory and prints its location to stderr.
Without --repo, only planning and clarify proposals are supported.
run starts bounded workers on the selected platform, saving results locally.
Agent progress, loaded skills, and reported token totals print to stderr; stdout stays JSON.
run: --step-timeout-seconds <1..600> sets the per-step deadline (default 180s).
Step estimates are rough and separate from the enforced run and step deadlines.
Execution scope must list individual files. Feature/fix runs produce an unapplied patch.
apply verifies the saved candidate and review chain before updating its original local checkout.
--check validates application without writing files. Configured QA commands use a temporary scoped copy.
`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { repo: { type: 'string' }, save: { type: 'boolean' }, check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      'timeout-seconds': { type: 'string' }, 'step-timeout-seconds': { type: 'string' },
      model: { type: 'string' }, domain: { type: 'string' }, platform: { type: 'string' },
      skill: { type: 'string', multiple: true } },
  });
  if (values.help || !positionals.length) {
    process.stdout.write(help);
  } else if (['skills', 'tools'].includes(positionals[0])) {
    if (positionals.length !== 1 || values.repo || values.save || values.check || values.skill || values.model || values['timeout-seconds'] || values['step-timeout-seconds']) {
      throw new Error('Catalog commands accept only optional --domain and --platform selectors.');
    }
    const domain = values.domain ?? 'adobe-commerce', platform = values.platform ?? 'codex';
    if (!['generic', 'adobe-commerce'].includes(domain) || !['codex', 'copilot', 'claude'].includes(platform)) throw new Error('Unknown catalog domain or platform.');
    process.stdout.write(`${JSON.stringify({ domain, platform,
      [positionals[0]]: positionals[0] === 'skills' ? (domain === 'generic' ? [] : skillCatalog()) : toolCatalog() }, null, 2)}\n`);
  } else if (positionals.length !== 2) {
    throw new Error('Expected a command and one input path. Use --help.');
  } else if (['plan', 'run'].includes(positionals[0])) {
    if (values.check) throw new Error('--check applies only to apply.');
    const execute = positionals[0] === 'run';
    if (!execute && (values['timeout-seconds'] || values['step-timeout-seconds'] || values.model)) throw new Error('--model and timeout options apply only to run.');
    if (execute && (!values.repo || values.save)) throw new Error('run requires --repo and saves automatically; omit --save.');
    const config = resolveConfig(JSON.parse(readFileSync(positionals[1], 'utf8')),
      { domain: values.domain, platform: values.platform, skills: values.skill });
    if (execute && !['planning', 'review', 'feature', 'fix'].includes(config.workflow)) throw new Error('run supports planning, review, and feature/fix patch proposals.');
    if (execute && config.platform === 'copilot') requireCopilotAuthentication();
    if (execute && config.platform === 'claude') requireClaudeAuthentication();
    const snapshot = values.repo ? snapshotRepository(values.repo) : null;
    const plan = createPlan(config, snapshot);
    if (execute) {
      const timeoutMs = Number(values['timeout-seconds'] ?? 180) * 1000;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000) throw new Error('Run deadline must be greater than 0 and at most 600 seconds.');
      const stepTimeoutMs = values['step-timeout-seconds'] === undefined ? DEFAULT_STEP_TIMEOUT_MS : Number(values['step-timeout-seconds']) * 1000;
      const timing = stepTiming(plan, { runTimeoutMs: timeoutMs, stepTimeoutMs });
      process.stderr.write(`${formatExecutionPlan(plan, timing)}\nDeadlines: ${timeoutMs / 1000}s run; at most ${stepTimeoutMs / 1000}s per step within that run.\n`);
      if (timing.runBudgetLimited || timing.stepBudgetLimited) process.stderr.write('Timing notice: an estimated upper range exceeds the selected deadline.\n');
      const directory = savePlan(plan);
      process.stderr.write(`Saved: ${directory}\n`);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.once('SIGINT', cancel);
      process.once('SIGTERM', cancel);
      try {
        const result = await executePlan(plan, directory, {
          timeoutMs, stepTimeoutMs, model: values.model, signal: controller.signal,
          onProgress: (event) => {
            const message = formatProgress(event);
            if (message) process.stderr.write(`${message}\n`);
          },
        });
        process.stdout.write(`${JSON.stringify({ runId: result.runId, domain: result.domain, platform: result.platform, executionStatus: result.executionStatus, qualityOutcome: result.qualityOutcome,
          budget: result.budget, usage: result.usage, artifacts: result.artifacts,
          ...(result.integrations ? { integrations: result.integrations } : {}),
          ...(result.quality ? { acceptance: result.quality } : {}),
          acceptanceCurrent: Boolean(result.quality && result.quality.candidateRevision === result.candidate?.revision),
          reworkRoundsUsed: Math.max(0, result.candidates.length - 1),
          checks: result.tasks.filter((task) => task.checkStatus && task.checkStatus !== 'not-run')
            .map((task) => ({ stage: task.id, attempt: task.attempt, status: task.checkStatus, evidenceRevision: task.checkEvidenceRevision })),
          ...(result.candidate ? { candidate: result.candidate } : {}), limitations: result.limitations, directory: result.directory }, null, 2)}\n`);
        if (result.executionStatus === 'blocked') process.exitCode = 2;
      } finally {
        process.removeListener('SIGINT', cancel);
        process.removeListener('SIGTERM', cancel);
      }
    } else {
      if (values.save) process.stderr.write(`Saved: ${savePlan(plan)}\n`);
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    }
  } else if (positionals[0] === 'inspect') {
    if (values.repo || values.save || values.check || values['timeout-seconds'] || values['step-timeout-seconds'] || values.model || values.domain || values.platform || values.skill) throw new Error('inspect accepts only a saved-run directory.');
    process.stdout.write(`${JSON.stringify(inspectPlan(positionals[1]), null, 2)}\n`);
  } else if (positionals[0] === 'apply') {
    if (values.repo || values.save || values['timeout-seconds'] || values['step-timeout-seconds'] || values.model || values.domain || values.platform || values.skill) throw new Error('apply accepts only a saved-run directory and optional --check.');
    process.stdout.write(`${JSON.stringify(applyCandidate(positionals[1], { check: values.check }), null, 2)}\n`);
  } else {
    throw new Error('Unknown command. Use --help.');
  }
} catch (error) {
  process.stderr.write(`AgenticCommerce: ${error.message}\n`);
  process.exitCode = 1;
}
