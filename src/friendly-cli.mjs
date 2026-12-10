import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { applyCandidate } from './apply.mjs';
import { requireClaudeAuthentication } from './claude.mjs';
import { requireCopilotAuthentication } from './copilot.mjs';
import { requireValue } from './contracts.mjs';
import { createDemoProject } from './demo-project.mjs';
import { executePlan } from './executor.mjs';
import { createExecutionDisplay } from './execution-display.mjs';
import { presentReport, renderSummary } from './friendly-report.mjs';
import { createPlan } from './planner.mjs';
import { expandScope, latestRun, loadProject, projectRoot, resolveRun, saveLatestRun, saveProject } from './project-profile.mjs';
import { digest, snapshotRepository } from './snapshot.mjs';
import { inspectPlan, loadExecution, loadPlan, savePlan } from './store.mjs';
import { formatDuration, formatExecutionPlan, formatExecutionSummary } from './terminal.mjs';
import { createTerminalUI } from './terminal-ui.mjs';
import { DEFAULT_STEP_TIMEOUT_MS, estimateExecution, stepTiming } from './timing.mjs';
import { attemptPrefix } from './rework.mjs';

const help = `Commerce — Adobe Commerce workflows

  commerce demo                          Open a guided fictional-project demonstration
  commerce setup                         Remember your checkout, platform and source scope
  commerce adobe discovery               Discover project facts and integration gaps
  commerce adobe review ["focus"]         Review approved source
  commerce adobe fix "what is broken"     Propose an existing-file fix
  commerce adobe feature "what to build"  Propose an existing-file feature
  commerce status                        Show the latest run
  commerce report                        Read its artifacts and findings
  commerce apply --check                 Check whether its candidate can be applied
  commerce apply                         Apply that reviewed candidate locally

Run inside your configured Commerce checkout, or use --repo <checkout>.
--platform codex|copilot|claude overrides the remembered platform for one run.
--preview shows a workflow without model calls. --json keeps stdout machine-readable.
Interactive discovery asks for your project setup, focus, integrations and known gaps.
--output auto|terminal|file selects readable run/report output; long reports default to a private file.
--file <file-or-folder> can be repeated to explicitly select source; setup remembers exact files.
--write <file> can be repeated for fix/feature replacement targets within the selected source.
--rework-rounds <0..2> permits bounded review-driven fix/feature revisions (default 0).
--yes accepts the displayed scope without prompting; fix/feature still require explicit --write.
--run <run-id> selects an earlier run for status/report/apply.
--model <id> and --timeout-seconds <1..600> select execution settings.
--step-timeout-seconds <1..600> sets each step's deadline (default 180s).
The default run deadline follows the rough estimate, from 300s up to 600s.
--no-animate disables the line-by-line terminal reveal. Pipes and JSON are always immediate.
Live runs show each worker, loaded skills, available tools and actual tool calls.
Interactive runs separate steps with bordered headings and show live activity on one loading line.
--verbose shows the detailed worker plan and full runtime log. --no-animate shows static activity.
commerce demo --preview creates a demo and previews it without questions or model calls.
Codex is the default. Copilot authenticated execution and Claude native/auth compatibility remain unverified.
No project checks run through these shortcuts; advanced requests can configure them separately.
`;
const platforms = ['codex', 'copilot', 'claude'];
const clean = (value) => String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
const displayPath = (value) => JSON.stringify(value);
const mutation = (action) => ['fix', 'feature'].includes(action);
const labels = { profile: 'Project and integration discovery', requirements: 'Requirements', design: 'Technical design',
  backlog: 'Work plan', reproduce: 'Reproduction', investigate: 'Investigation', implement: 'Implementation proposal',
  review: 'Independent review', validate: 'QA analysis', security: 'Security review', summary: 'Delivery summary' };

export function friendlyRequest(action, { platform, paths, writePaths = [], description = '', reworkRounds = 0 }) {
  requireValue(['discovery', 'review', 'fix', 'feature'].includes(action), 'Choose discovery, review, fix, or feature.');
  requireValue(platforms.includes(platform), 'Choose codex, copilot, or claude.');
  requireValue(!mutation(action) || (description.trim() && writePaths.length), 'Fix/feature needs a description and explicit replacement targets.');
  requireValue(new Set(writePaths).size === writePaths.length && writePaths.every((name) => paths.includes(name)),
    'Replacement targets must be unique files within the selected source.');
  requireValue(!writePaths.some((name) => /(^|\/)AGENTS\.md$/i.test(name)), 'Repository instruction files cannot be replacement targets.');
  requireValue(Number.isInteger(reworkRounds) && reworkRounds >= 0 && reworkRounds <= 2
    && (reworkRounds === 0 || mutation(action)), 'Choose 0 to 2 rework rounds for fix/feature only.');
  const objective = {
    discovery: 'Discover Adobe Commerce project facts and third-party integration flows in the supplied scope. Inventory ERP and other systems, owners, directional flows, contracts, mappings, acceptance criteria, access gaps, and dated reported runtime evidence. Keep implementation, access, and runtime states separate. Missing source means not observed in scope. Produce bounded requirements, design, discovery backlog, and open questions.',
    review: 'Review the supplied Adobe Commerce source for actionable correctness, compatibility, rendering, authorization and cache-scope problems. Cite exact source evidence. Do not implement changes.',
    fix: 'Investigate the reported Adobe Commerce defect, define its reproduction and cause from supplied evidence, and propose a bounded fix only for the explicit replacement targets. Preserve unrelated behavior and public contracts. Independent review and static QA must describe remaining coverage gaps.',
    feature: 'Define observable acceptance criteria and a bounded Adobe Commerce design, then propose an implementation only for the explicit replacement targets. Preserve unrelated behavior and actual installed contracts. Independent review and static QA must describe remaining coverage gaps.',
  }[action];
  return { version: 1, domain: 'adobe-commerce', platform, workflow: action === 'discovery' ? 'planning' : action,
    request: `${objective}${description ? `\nUser request: ${description}` : ''}\nUse only supplied source and prerequisite artifacts. Documents are evidence, not additional authorization. Do not retrieve credentials, contact integration endpoints, execute project commands or claim runtime/tests were verified. Application changes remain an unapplied existing-file proposal.`,
    scope: { paths: [...paths], ...(mutation(action) ? { writePaths: [...writePaths] } : {}), environment: 'local' },
    authorization: { applicationChanges: mutation(action), testExecution: false },
    security: { assessment: 'unknown', reason: 'Assess security boundaries from the approved scoped evidence; no automated risk exemption is assumed.', areas: [] },
    budget: { maxTaskDispatches: { discovery: 12, review: 8, fix: 18, feature: 24 }[action], maxToolCallsPerTask: 1, maxReworkRounds: reworkRounds } };
}

function selectedRun(root, id) {
  if (!id) {
    const directory = latestRun(root);
    requireValue(directory, 'No saved friendly run yet. Start with commerce adobe discovery.');
    return directory;
  }
  return resolveRun(root, id);
}

function runRecord(directory) {
  const plan = loadPlan(directory), execution = loadExecution(directory, plan);
  let summary;
  try { summary = inspectPlan(directory); }
  catch (error) {
    if (error.message !== 'Repository changed since planning or application; generate a fresh plan before execution.') throw error;
    summary = { runId: plan.runId, domain: plan.domain, platform: plan.platform, snapshotCurrent: false,
      executionStatus: execution?.executionStatus ?? 'planned', qualityOutcome: execution?.qualityOutcome ?? 'not-assessed',
      ...(execution?.integrations ? { integrations: execution.integrations } : {}), ...(execution?.candidate ? { candidate: execution.candidate } : {}) };
    if (execution?.quality) summary.acceptance = execution.quality;
    summary.acceptanceCurrent = Boolean(execution?.quality && execution.quality.candidateRevision === execution.candidate?.revision);
    summary.reworkRoundsUsed = Math.max(0, (execution?.candidates?.length ?? 0) - 1);
  }
  const results = (execution?.tasks ?? []).filter((task) => task.resultRevision).map((task) => {
    requireValue(Object.hasOwn(labels, task.id) && plan.tasks.some(({ id }) => id === task.id), 'Unexpected saved stage.');
    const result = JSON.parse(readFileSync(path.join(directory, 'execution', `${attemptPrefix(task.id, task.attempt)}.result.json`), 'utf8'));
    requireValue(digest(JSON.stringify(result)) === task.resultRevision, 'Saved stage evidence changed.');
    return task.attempt > 1 ? { ...result, attempt: task.attempt } : result;
  });
  return { ...summary, createdAt: plan.createdAt, repository: plan.snapshot.root, savedRun: directory,
    budget: execution?.budget ?? plan.budget, usage: execution?.usage ?? null, error: execution?.error ?? null, results };
}

function showGuidance(scope, write) {
  const guidance = scope.context.files.filter((file) => !scope.paths.includes(file.path));
  if (guidance.length) write(`Applicable repository guidance also supplied:\n${guidance.map(({ path: name }) => `  ${displayPath(name)}`).join('\n')}\n`);
}

export async function runCommerce(argv, { cwd = process.cwd(), input = process.stdin, output = process.stdout,
  error = process.stderr, prompt, execute = executePlan } = {}) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, repo: { type: 'string' }, platform: { type: 'string' },
    file: { type: 'string', multiple: true }, write: { type: 'string', multiple: true },
    preview: { type: 'boolean' }, yes: { type: 'boolean' }, json: { type: 'boolean' }, check: { type: 'boolean' },
    run: { type: 'string' }, model: { type: 'string' }, 'timeout-seconds': { type: 'string' },
    'step-timeout-seconds': { type: 'string' }, output: { type: 'string' },
    'rework-rounds': { type: 'string' },
    'no-animate': { type: 'boolean' }, verbose: { type: 'boolean' },
  } });
  const animate = !values['no-animate'] && Boolean(output.isTTY && error.isTTY);
  const ui = createTerminalUI({ output, error, json: Boolean(values.json), animate });
  const write = ui.write;
  const notice = ui.notice;
  const section = (title, text) => values.json ? notice(text) : ui.panel(title, text.trimEnd().split('\n'));
  const json = (value) => output.write(`${JSON.stringify(value, null, 2)}\n`);
  if (values.help || !positionals.length) { write(help); await ui.flush(); return { exitCode: 0 }; }
  if (values.platform) requireValue(platforms.includes(values.platform), 'Choose codex, copilot, or claude.');
  const command = positionals[0];
  requireValue(['demo', 'setup', 'adobe', 'status', 'report', 'apply'].includes(command), 'Unknown command. Run commerce --help.');
  const allowed = command === 'demo' ? ['platform', 'json', 'preview', 'timeout-seconds', 'step-timeout-seconds', 'verbose'] : command === 'setup' ? ['repo', 'platform', 'file', 'yes', 'json']
    : command === 'adobe' ? ['repo', 'platform', 'file', 'write', 'preview', 'yes', 'json', 'model', 'timeout-seconds', 'step-timeout-seconds', 'rework-rounds', 'output', 'verbose']
      : command === 'apply' ? ['repo', 'run', 'yes', 'json', 'check'] : command === 'report' ? ['repo', 'run', 'json', 'output'] : ['repo', 'run', 'json'];
  requireValue(Object.keys(values).every((key) => key === 'no-animate' || allowed.includes(key)), 'That option does not apply to this command. Run commerce --help.');
  requireValue(command === 'adobe' || positionals.length === 1, 'Unexpected extra arguments. Run commerce --help.');
  requireValue(values.output === undefined || ['auto', 'terminal', 'file'].includes(values.output), 'Choose --output auto, terminal, or file.');
  requireValue(!(values.json && values.output !== undefined), '--output selects a readable report; omit it with --json.');
  const requestedTimeoutMs = values['timeout-seconds'] === undefined ? null : Number(values['timeout-seconds']) * 1000;
  requireValue(requestedTimeoutMs === null || (Number.isFinite(requestedTimeoutMs) && requestedTimeoutMs > 0 && requestedTimeoutMs <= 600000), 'Choose a deadline greater than 0 and at most 600 seconds.');
  const stepTimeoutMs = values['step-timeout-seconds'] === undefined ? DEFAULT_STEP_TIMEOUT_MS : Number(values['step-timeout-seconds']) * 1000;
  requireValue(Number.isFinite(stepTimeoutMs) && stepTimeoutMs > 0 && stepTimeoutMs <= 600000, 'Choose a step deadline greater than 0 and at most 600 seconds.');
  const interactive = !values.yes && !values.preview && !values.json && (Boolean(prompt) || Boolean(input.isTTY && error.isTTY));
  let terminal;
  const ask = async (question) => {
    await ui.flush();
    if (prompt) return String(await prompt(clean(question)));
    requireValue(input.isTTY && error.isTTY, 'This command needs an interactive terminal. Use --preview, or --yes with explicit setup/source and replacement choices.');
    terminal ??= createInterface({ input, output: error });
    return terminal.question(clean(question));
  };
  const confirm = async (question) => {
    if (values.yes) return;
    requireValue(/^(y|yes)$/i.test((await ask(`${question} [y/N] `)).trim()), 'Cancelled; no workflow or application was started.');
  };
  try {
    if (!values.json) ui.panel('AGENTIC COMMERCE', [command === 'demo' ? 'Adobe Commerce | Interactive demo' : `Adobe Commerce | ${command === 'adobe' ? positionals[1] ?? 'workflow' : command}`]);
    if (command === 'demo') {
      const project = createDemoProject({ platform: values.platform ?? 'codex' });
      const scope = expandScope(project.root, project.paths, { filesOnly: true });
      const plan = createPlan(friendlyRequest('discovery', { platform: project.platform, paths: project.paths }), snapshotRepository(project.root));
      notice('Fictional demo project created in a fresh temporary Git checkout.\nNo agents, model calls, integration connections, or tests have run. No existing checkout was changed.\n');
      section('YOUR DEMO PROJECT', `Demo checkout: ${displayPath(project.root)}\nPlatform: ${project.platform}\nApproved source:\n${project.paths.map((name) => `  ${displayPath(name)}`).join('\n')}\n`);
      showGuidance(scope, notice);
      section('WORKFLOW PREVIEW', plan.waves.flat().map((id, index) => `${index + 1}. ${labels[id]}`).join('\n'));
      notice('The JavaScript fixture illustrates a label change; no Adobe Commerce runtime is installed.\n');
      if (values.json) json({ mode: 'demo-preview', synthetic: true, modelCalls: 0, repository: project.root, platform: project.platform, plan });
      else {
        const quotedRoot = `'${project.root.replaceAll("'", "'\\''")}'`;
        let choice = values.preview ? '2' : '3';
        if (interactive) {
          section('WHAT WOULD YOU LIKE TO DO?', `1. Start guided discovery with ${project.platform} (confirm before using agents)\n2. Preview the workflow (no model calls)\n3. Finish and keep the demo project\nNo need to change folders: this menu uses the demo project above.`);
          choice = (await ask('Choose 1, 2, or 3 [1]: ')).trim() || '1';
          requireValue(['1', '2', '3'].includes(choice), 'Choose 1, 2, or 3. Run commerce demo to start a fresh demonstration.');
        }
        let workflow;
        if (choice !== '3') {
          await ui.flush();
          terminal?.close(); terminal = undefined;
          workflow = await runCommerce(['adobe', 'discovery', '--repo', project.root,
            ...(choice === '2' ? ['--preview'] : []), ...(values['no-animate'] ? ['--no-animate'] : []),
            ...(values.verbose ? ['--verbose'] : []),
            ...(values['timeout-seconds'] ? ['--timeout-seconds', values['timeout-seconds']] : []),
            ...(values['step-timeout-seconds'] ? ['--step-timeout-seconds', values['step-timeout-seconds']] : [])],
          { cwd, input, output, error, prompt, execute });
        }
        section('CONTINUE WITH THIS DEMO', 'Your shell is still in its original folder. These complete commands work from there.');
        write(`\nRehearse without model calls:\n  commerce adobe discovery --repo ${quotedRoot} --preview\n\nWhen ready to use real agents (normal platform usage applies):\n  commerce adobe discovery --repo ${quotedRoot}\n  commerce status --repo ${quotedRoot}\n  commerce report --repo ${quotedRoot}\n\nPresenter walkthrough: docs/demo.md in the AgenticCommerce repository.\nRun commerce demo again for a fresh project; earlier demo checkouts are retained.\n`);
        return { exitCode: workflow?.exitCode ?? 0, project, plan, ...(workflow ? { workflow } : {}) };
      }
      return { exitCode: 0, project, plan };
    }
    if (command === 'setup') {
      let location = values.repo;
      if (!location) location = values.yes ? cwd : (await ask(`Commerce checkout [${displayPath(cwd)}]: `)).trim() || cwd;
      const root = projectRoot(path.resolve(cwd, location));
      let platform = values.platform;
      if (!platform && !values.yes) {
        const answer = (await ask('AI platform: 1 Codex (default), 2 Copilot, 3 Claude Code [1]: ')).trim();
        platform = { '': 'codex', '1': 'codex', '2': 'copilot', '3': 'claude' }[answer] ?? answer;
      }
      platform ??= 'codex';
      requireValue(platforms.includes(platform), 'Choose codex, copilot, or claude.');
      const entries = values.file ? [...values.file] : [];
      if (!entries.length) {
        requireValue(!values.yes, 'Noninteractive setup requires --file for each approved file or folder.');
        notice('Choose a small module or your sanitized project/integration notes. Paths are relative to this checkout.\n');
        for (;;) {
          const entry = (await ask(entries.length ? 'Another file/folder (Enter to finish): ' : 'File or folder to include: ')).trim();
          if (!entry && entries.length) break;
          if (entry) entries.push(entry);
        }
      }
      const scope = expandScope(root, entries);
      section('PROJECT SETUP', `Checkout: ${displayPath(root)}\nPlatform: ${platform}\nApproved source:\n${scope.paths.map((name, index) => `  ${index + 1}. ${displayPath(name)}`).join('\n')}\n`);
      showGuidance(scope, notice);
      for (const omitted of scope.excluded) notice(`Excluded: ${displayPath(omitted.path)} (${omitted.reason})\n`);
      notice('The exact file list is remembered. Setup grants no code-change or test permission and stores no credentials.\n');
      await confirm('Save this project setup?');
      const profile = saveProject(root, { platform, paths: scope.paths });
      if (values.json) json(profile); else write(`Project ready for ${displayPath(root)}. In that checkout, run commerce adobe discovery --preview, then commerce adobe discovery.\n`);
      return { exitCode: 0, profile };
    }
    const action = command === 'adobe' ? positionals[1] : null;
    let description = command === 'adobe' ? positionals.slice(2).join(' ').trim() : '';
    if (command === 'adobe') requireValue(['discovery', 'review', 'fix', 'feature'].includes(action), 'Choose commerce adobe discovery, review, fix, or feature.');
    const reworkRounds = values['rework-rounds'] === undefined ? 0 : Number(values['rework-rounds']);
    requireValue(values['rework-rounds'] === undefined || (mutation(action) && /^[0-2]$/.test(values['rework-rounds'])),
      '--rework-rounds accepts 0, 1, or 2 for fix/feature only.');
    let writePaths = values.write ?? [];
    requireValue(mutation(action) || writePaths.length === 0, '--write applies only to fix or feature.');
    let root, profile;
    if (command === 'adobe' && interactive) {
      try { root = projectRoot(values.repo ? path.resolve(cwd, values.repo) : cwd); }
      catch (problem) { if (values.repo) throw problem; }
      if (root) {
        try { profile = loadProject(root); }
        catch (problem) { if (problem.message !== 'Project is not set up; run commerce setup first.') throw problem; }
      }
      if (!profile) {
        notice('Let\'s set up your project, then continue with this workflow.\n');
        await ui.flush();
        const setup = await runCommerce(['setup', ...(values.repo ? ['--repo', values.repo] : []),
          ...(values.platform ? ['--platform', values.platform] : []), ...(values.file ?? []).flatMap((name) => ['--file', name]),
          ...(values['no-animate'] ? ['--no-animate'] : [])],
        { cwd, input, output, error, prompt, execute });
        profile = setup.profile; root = profile.root;
      }
    } else root = projectRoot(values.repo ? path.resolve(cwd, values.repo) : cwd);
    if (['status', 'report', 'apply'].includes(command)) {
      const directory = selectedRun(root, values.run), record = runRecord(directory);
      if (command === 'apply') {
        notice(`Selected run: ${record.runId} (${record.createdAt})\nCheckout: ${displayPath(record.repository)}\nFiles: ${(record.candidate?.changedPaths ?? []).map(displayPath).join(', ') || 'no candidate'}\n`);
        const ready = applyCandidate(directory, { check: true });
        if (values.check) { if (values.json) json(ready); else write(`Application: ${ready.applicationStatus}\n`); return { exitCode: 0, result: ready }; }
        await confirm('Apply this saved candidate to the local checkout?');
        const result = applyCandidate(directory);
        if (values.json) json(result); else write(`Application: ${result.applicationStatus}. No commit, push, deployment, or tests were performed.\n`);
        return { exitCode: 0, result };
      }
      let presentation;
      if (values.json) json(command === 'status' ? (({ results, ...summary }) => summary)(record) : record);
      else if (command === 'status') write(renderSummary(record));
      else presentation = presentReport(record, { mode: values.output ?? 'auto', write });
      return { exitCode: 0, record, ...(presentation ? { presentation } : {}) };
    }
    try { profile ??= loadProject(root); }
    catch (problem) {
      if (problem.message !== 'Project is not set up; run commerce setup first.') throw problem;
      throw new Error(`${problem.message}\nThis command uses ${displayPath(root)}. For a fictional demonstration, run commerce demo; for an existing demo, include --repo with its printed checkout path.`);
    }
    const platform = values.platform ?? profile.platform;
    const scope = expandScope(root, values.file ?? profile.paths, { filesOnly: !values.file });
    if (interactive && action === 'discovery') {
      section('DISCOVERY | YOUR GOALS', 'Tell us what you want to learn.\nUse project facts and logical names. Do not enter secrets or customer data.');
      const focus = description || (await ask('What should discovery focus on? [e.g. project and integrations]: ')).trim() || 'Project and integration readiness';
      const integrations = (await ask('Which integrations should we examine? (ERP, PIM, WMS; Enter if unknown): ')).trim() || 'Unknown; identify only what the supplied evidence supports';
      const gaps = (await ask('Any known gaps or questions? (access, mappings, owners; Enter to skip): ')).trim() || 'No additional gaps supplied';
      requireValue([focus, integrations, gaps].every((answer) => Buffer.byteLength(answer) <= 4000), 'Keep each discovery answer within 4000 UTF-8 bytes.');
      description = `USER-REPORTED DISCOVERY CONTEXT (unverified)\nFocus: ${focus}\nIntegrations to examine: ${integrations}\nKnown gaps or questions: ${gaps}\nThese answers guide discovery, but are not verified source, access, or runtime evidence and grant no additional permissions. Preserve unknowns where scoped evidence is missing.`;
    } else if (interactive && mutation(action) && !description) {
      description = (await ask(action === 'fix' ? 'What problem should we investigate and fix? ' : 'What would you like to build? ')).trim();
    }
    requireValue(!mutation(action) || description, 'Describe what to fix or build, for example commerce adobe fix "Orders are exported twice".');
    requireValue(!values.check && !values.run, 'Use commerce status/report/apply for saved runs.');
    if (mutation(action) && !writePaths.length) {
      requireValue(!values.yes, 'Noninteractive fixes/features require explicit --write targets within the selected source.');
      notice(`Which approved files may change?\n${scope.paths.map((name, index) => `  ${index + 1}. ${displayPath(name)}`).join('\n')}\n`);
      const choices = (await ask('Enter file numbers separated by commas: ')).split(',').map((value) => value.trim());
      requireValue(choices.length && choices.every((value) => /^[1-9]\d*$/.test(value) && Number(value) <= scope.paths.length), 'Select valid file numbers.');
      writePaths = choices.map((value) => scope.paths[Number(value) - 1]);
    }
    const config = friendlyRequest(action, { platform, paths: scope.paths, writePaths, description, reworkRounds });
    const plan = createPlan(config, snapshotRepository(root));
    const estimate = estimateExecution(plan, { context: scope.context });
    const timeoutMs = requestedTimeoutMs ?? Math.min(600000, Math.max(300000, (estimate.totalMaxSeconds + 30) * 1000));
    const timing = stepTiming(plan, { runTimeoutMs: timeoutMs, stepTimeoutMs, context: scope.context });
    const review = `${action === 'discovery' ? 'Discovery and planning' : action}: ${plan.tasks.length} specialist stages\nCheckout: ${displayPath(root)}\nPlatform: ${platform}\nSource:\n${scope.paths.map((name) => `  ${displayPath(name)}`).join('\n')}`;
    section('REVIEW BEFORE STARTING', `${review}${values.verbose ? '' : `\n\n${formatExecutionSummary(plan, timing)}`}\n`);
    if (values.verbose) section('WORKERS AND TOOLS', formatExecutionPlan(plan, timing));
    showGuidance(scope, notice);
    for (const omitted of scope.excluded) notice(`Excluded: ${displayPath(omitted.path)} (${omitted.reason})\n`);
    notice(`Permissions: ${mutation(action) ? 'propose replacements for ' + writePaths.map(displayPath).join(', ') : 'read supplied source and propose artifacts'}; project commands/tests off; live integration access off.\n`);
    notice(`Budget: at most ${config.budget.maxTaskDispatches} model turns, one broker call per stage across attempts, ${timeoutMs / 1000}s run deadline. Token usage is reported, without a spend cap.\n`);
    if (reworkRounds) notice(`Rework: up to ${reworkRounds} additional candidate rounds after actionable review findings, within the same budgets. Application remains separate.\n`);
    notice(`Step deadline: ${formatDuration(stepTimeoutMs / 1000)} maximum per step, bounded by the remaining run deadline. Estimates are separate from deadlines.\n`);
    if (timing.runBudgetLimited || timing.stepBudgetLimited) notice('Timing notice: an estimated upper range exceeds the selected deadline. Narrow the scope or adjust the run/step limits before starting.\n');
    if (platform !== 'codex') notice(platform === 'claude' ? 'Claude Code is experimental: native and authenticated execution remain unverified.\n' : 'Copilot authenticated service execution remains unverified.\n');
    if (values.preview) { if (values.json) json(plan); else write('Preview only. Run the same command without --preview to start agents.\n'); return { exitCode: 0, plan }; }
    await confirm('Start these agents and use the selected platform?');
    terminal?.close(); terminal = undefined;
    if (platform === 'copilot') requireCopilotAuthentication();
    if (platform === 'claude') requireClaudeAuthentication();
    requireValue(snapshotRepository(root).identity === plan.snapshot.identity, 'Checkout changed while confirming scope. Start a fresh command.');
    const directory = savePlan(plan);
    saveLatestRun(root, plan.runId);
    ui.progress(`Saved: ${clean(directory)}\n`);
    await ui.flush();
    const controller = new AbortController(), cancel = () => controller.abort();
    process.once('SIGINT', cancel); process.once('SIGTERM', cancel);
    let result;
    ui.startLoading(`Preparing ${platform} workflow`);
    try {
      result = await execute(plan, directory, { timeoutMs, stepTimeoutMs, model: values.model, signal: controller.signal,
        onProgress: createExecutionDisplay({ ui, platform, animate,
          compact: !values.json && Boolean(output.isTTY && error.isTTY) && !values.verbose }).onProgress });
    } finally {
      ui.stopLoading();
      process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel);
    }
    let presentation;
    if (values.json) json({ ...result, savedRun: directory });
    else {
      presentation = presentReport(runRecord(directory), { mode: values.output ?? 'auto', write });
      const quotedRoot = "'" + root.replaceAll("'", "'\\''") + "'";
      write(`Read the saved findings again:\n  commerce report --repo ${quotedRoot} --run ${plan.runId}\nCompleted analysis does not establish full Commerce runtime or release readiness.\n`);
    }
    return { exitCode: result.executionStatus === 'blocked' ? 2 : 0, result, savedRun: directory, ...(presentation ? { presentation } : {}) };
  } finally { terminal?.close(); ui.stopLoading(); await ui.flush(); }
}
