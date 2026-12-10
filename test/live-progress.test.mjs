import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { executePlan } from '../src/executor.mjs';
import { runCommerce } from '../src/friendly-cli.mjs';
import { latestRun } from '../src/project-profile.mjs';
import { stageLabel } from '../src/terminal.mjs';
import { emptyIntegrationContent } from './fixtures/integration-register.mjs';

const source = 'integration-notes.txt';
const original = 'Synthetic order export notes; access and runtime are unverified.\n';
const sink = (isTTY = false) => ({ isTTY, columns: 80, content: '',
  write(value) { this.content += value; return true; } });

async function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'commerce-live-progress-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, source), original);
  execFileSync('git', ['-C', root, 'add', '--', source]);
  await runCommerce(['setup', '--repo', root, '--file', source, '--yes'], {
    cwd: root, input: { isTTY: false }, output: sink(), error: sink(),
  });
  return { root, async run(args, options = {}) {
    const output = options.output ?? sink(), error = options.error ?? sink();
    const result = await runCommerce(args, { cwd: root, input: { isTTY: false }, output, error, ...options });
    return { ...result, stdout: output.content, stderr: error.content };
  } };
}

function syntheticExecutor(seen) {
  return (plan, directory, options) => {
    seen.push(plan);
    return executePlan(plan, directory, { ...options,
      preflight: async () => ({ version: 'synthetic', tools: [], mode: 'context-only' }),
      worker: async (input) => {
        if (input.task.id === 'profile' && !input.toolHistory.length) {
          return { result: { kind: 'tool', inputRevision: input.inputRevision,
            call: { name: 'source.read', arguments: { path: source } }, result: null },
          usage: { input_tokens: 4, output_tokens: 2 } };
        }
        return { result: { kind: 'result', inputRevision: input.inputRevision, call: null, result: {
          taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
          outcome: 'delivered', artifacts: input.task.outputs.map((type) => ({ type,
            content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Synthetic scoped artifact.' })),
          findings: [], questions: [], limitations: ['Synthetic supplied source only; no runtime checks executed.'],
        } }, usage: { input_tokens: 4, output_tokens: 2 } };
      },
    });
  };
}

test('verbose friendly execution distinguishes planned workers and tools from actual broker calls', async (t) => {
  const f = await fixture(t), seen = [];
  const run = await f.run(['adobe', 'discovery', '--yes', '--verbose'], { execute: syntheticExecutor(seen) });
  const plan = seen[0], route = plan.waves.flat();
  assert.equal(run.result.executionStatus, 'completed');
  assert.match(run.stdout, /Planned steps \(work has not started\)/);
  assert.match(run.stdout, /Available tools are permissions, not evidence of a tool call/);
  for (const [index, id] of route.entries()) {
    const task = plan.tasks.find((entry) => entry.id === id);
    assert.ok(run.stdout.includes(`${index + 1}/${route.length} ${stageLabel(id)}`));
    assert.ok(run.stdout.includes(`Worker: ${task.role}`));
    for (const skill of task.skills) assert.ok(run.stdout.includes(skill.id));
    for (const tool of task.tools) assert.ok(run.stdout.includes(tool.name));
    assert.ok(run.stderr.includes(`Step ${index + 1}/${route.length}: ${stageLabel(id)}`));
    assert.ok(run.stderr.includes(`Step ${index + 1}/${route.length} completed: ${stageLabel(id)}`));
    assert.ok(run.stderr.includes(`Worker started: ${task.role} | ${id} turn 1 | codex`));
  }
  assert.match(run.stderr, /Checking platform: codex/);
  assert.match(run.stderr, /Platform ready: codex/);
  assert.equal((run.stderr.match(/Tool started: source\.read/g) ?? []).length, 1);
  assert.equal((run.stderr.match(/Tool completed: source\.read/g) ?? []).length, 1);
  assert.doesNotMatch(run.stderr, /Tool started: source\.search/);
  assert.match(run.stderr, /Worker started: orchestrator \| profile turn 2/);
  assert.match(run.stderr, /Tokens: profile turn 2/);
  assert.match(run.stderr, /Run tokens \(completed\)/);
  assert.match(run.stderr, /Artifacts saved:/);
  assert.match(run.stderr, /Configured checks: not-run/);
  assert.doesNotMatch(run.stdout + run.stderr, /\u001b|\r/);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), original);
});

test('JSON stdout remains one parseable result while live usage and actual tool activity stay on stderr', async (t) => {
  const f = await fixture(t);
  const run = await f.run(['adobe', 'discovery', '--yes', '--json'], {
    output: sink(true), error: sink(true), execute: syntheticExecutor([]),
  });
  const result = JSON.parse(run.stdout);
  assert.equal(result.executionStatus, 'completed');
  assert.equal(result.savedRun, latestRun(f.root));
  assert.match(run.stderr, /Tool started: source\.read/);
  assert.match(run.stderr, /Run tokens \(completed\)/);
  assert.doesNotMatch(run.stdout + run.stderr, /\u001b|\r/);
});

test('TTY execution groups actual activity under numbered step borders', async (t) => {
  const f = await fixture(t);
  const run = await f.run(['adobe', 'discovery', '--yes', '--no-animate'], {
    output: sink(true), error: sink(true), execute: syntheticExecutor([]),
  });
  assert.equal(run.result.executionStatus, 'completed');
  for (let index = 1; index <= 5; index++) {
    assert.match(run.stderr, new RegExp(`│ STEP ${index}/5 · RUNNING`));
    assert.match(run.stderr, new RegExp(`STEP ${index}/5 COMPLETED · delivered`));
  }
  assert.match(run.stderr, /│ Worker: orchestrator · codex/);
  assert.match(run.stderr, /Tool: source.read → "integration-notes.txt"/);
  assert.match(run.stderr, /Worker turn 2/);
  assert.match(run.stderr, /Tokens · turn 2/);
  assert.match(run.stderr, /Run tokens \(completed\)/);
  assert.doesNotMatch(run.stderr, /Running: profile|Available tools:|Goal:|Activity:|\u001b|\r/);
});

test('--verbose opts terminal execution into the full runtime log', async (t) => {
  const f = await fixture(t);
  const run = await f.run(['adobe', 'discovery', '--yes', '--no-animate', '--verbose'], {
    output: sink(true), error: sink(true), execute: syntheticExecutor([]),
  });
  assert.equal(run.result.executionStatus, 'completed');
  assert.match(run.stderr, /Step 1\/5: Project and integration discovery/);
  assert.match(run.stderr, /Running: profile \(orchestrator\) \| skills:/);
  assert.match(run.stderr, /Available tools: source.read, source.search/);
  assert.doesNotMatch(run.stderr, /STEP 1\/5 · RUNNING/);
});

test('Adobe discovery finishes work planning and security after a design prerequisite gap', async (t) => {
  const f = await fixture(t), stages = [];
  const run = await f.run(['adobe', 'discovery', '--yes', '--no-animate'], {
    output: sink(true), error: sink(true),
    execute: (plan, directory, options) => executePlan(plan, directory, { ...options,
      preflight: async () => ({ version: 'synthetic', tools: [], mode: 'context-only' }),
      worker: async (input) => {
        stages.push(input.task.id);
        return { result: { taskId: input.task.taskId, role: input.task.role, inputRevision: input.inputRevision,
          outcome: input.task.id === 'design' ? 'blocked' : 'delivered',
          artifacts: input.task.outputs.map((type) => ({ type,
            content: type === 'integration-register' ? emptyIntegrationContent(input) : 'Bounded proposal; ERP contract unavailable.' })),
          findings: [], questions: input.task.id === 'design' ? ['Who will supply the ERP contract?'] : [],
          limitations: ['Supplied synthetic source only; no access, runtime or implementation readiness verified.'],
        }, usage: { input_tokens: 4, output_tokens: 2 } };
      },
    }),
  });
  assert.equal(run.exitCode, 0);
  assert.equal(run.result.executionStatus, 'completed');
  assert.equal(run.result.qualityOutcome, 'findings');
  assert.deepEqual(stages, ['profile', 'requirements', 'design', 'backlog', 'security']);
  assert.match(run.stderr, /STEP 3\/5 COMPLETED · prerequisite gaps/);
  assert.match(run.stderr, /Discovery continues; prerequisites remain unresolved/);
  assert.match(run.stderr, /STEP 4\/5 COMPLETED · delivered/);
  assert.match(run.stderr, /STEP 5\/5 COMPLETED · delivered/);
  assert.match(run.stdout, /Status: completed \| quality: findings/);
  assert.match(run.stdout, /Open prerequisites: Technical design/);
  assert.equal(readFileSync(path.join(f.root, source), 'utf8'), original);
});

test('default confirmation stays concise while retaining exact scope, permissions, timing and budgets', async (t) => {
  const f = await fixture(t);
  const options = { execute: () => assert.fail('Preview must not execute workers'), output: sink(true), error: sink(true) };
  const preview = await f.run(['adobe', 'discovery', '--preview', '--no-animate'], options);
  const verbose = await f.run(['adobe', 'discovery', '--preview', '--no-animate', '--verbose'], {
    ...options, output: sink(true), error: sink(true),
  });
  assert.deepEqual(preview.plan.config, verbose.plan.config);
  assert.match(preview.stdout, /REVIEW BEFORE STARTING/);
  assert.ok(preview.stdout.includes(`Checkout: ${JSON.stringify(f.root)}`));
  assert.ok(preview.stdout.includes(JSON.stringify(source)));
  for (const id of preview.plan.waves.flat()) {
    assert.ok(preview.stdout.includes(stageLabel(id)));
    assert.ok(preview.stdout.includes(preview.plan.tasks.find((task) => task.id === id).role));
  }
  assert.match(preview.stdout, /Permissions: read supplied source and propose artifacts; project commands\/tests off; live integration access off/);
  assert.match(preview.stdout, /Budget: at most 12 model turns, one broker call per stage across attempts/);
  assert.match(preview.stdout, /run deadline/);
  assert.match(preview.stdout, /Step deadline:/);
  assert.match(preview.stdout, /Estimated total:.*rough; uncalibrated/);
  assert.match(preview.stdout, /Add --verbose/);
  assert.doesNotMatch(preview.stdout, /WORKERS AND TOOLS|Expected artifacts:|Available tools:|Skills:/);
  assert.ok(preview.stdout.split('\n').length < verbose.stdout.split('\n').length / 2,
    'The default confirmation should use less than half the detailed output');
  const fix = await f.run(['adobe', 'fix', 'Correct the scoped note', '--write', source,
    '--rework-rounds', '1', '--preview', '--no-animate']);
  assert.ok(fix.stdout.includes(`Permissions: propose replacements for ${JSON.stringify(source)}`));
  assert.match(fix.stdout, /Rework: up to 1 additional candidate rounds/);
  assert.equal(latestRun(f.root), null);
});

test('verbose preview lists every planned worker, skill and tool without launching execution or saving a run', async (t) => {
  const f = await fixture(t);
  const preview = await f.run(['adobe', 'discovery', '--preview', '--verbose'], {
    execute: () => assert.fail('Preview must not execute a worker or capability probe'),
  });
  const route = preview.plan.waves.flat();
  for (const [index, id] of route.entries()) {
    const task = preview.plan.tasks.find((entry) => entry.id === id);
    assert.ok(preview.stdout.includes(`${index + 1}/${route.length} ${stageLabel(id)}`));
    assert.ok(preview.stdout.includes(`Worker: ${task.role}`));
    for (const skill of task.skills) assert.ok(preview.stdout.includes(skill.id));
    for (const tool of task.tools) assert.ok(preview.stdout.includes(tool.name));
  }
  assert.match(preview.stdout, /Expected artifacts:/);
  assert.match(preview.stdout, /Preview only/);
  assert.doesNotMatch(preview.stderr, /Worker started:|Tool started:|Checking platform:|Tokens:/);
  assert.equal(latestRun(f.root), null);
});

async function waitForFrames(error, count = 3, since = 0) {
  const deadline = Date.now() + 2500;
  const frames = () => (error.content.slice(since).match(/\r\u001b\[2K[|/\\-] /g) ?? []).length;
  while (frames() < count && Date.now() < deadline) {
    await sleep(25);
  }
  assert.ok(frames() >= count,
    'An active terminal wait should display changing loading frames');
}

for (const stopped of ['failure', 'cancellation']) {
  test(`TTY loading animates during real waits and stops after executor ${stopped}`, { timeout: 15000 }, async (t) => {
    const f = await fixture(t), output = sink(true), error = sink(true);
    const listeners = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
    await assert.rejects(f.run(['adobe', 'discovery', '--yes'], { output, error,
      execute: async (plan, _directory, { onProgress, signal }) => {
        onProgress({ type: 'preflight.started', platform: plan.platform });
        await waitForFrames(error);
        onProgress({ type: 'preflight.completed', platform: plan.platform });
        const task = plan.tasks.find(({ id }) => id === plan.waves[0][0]);
        onProgress({ type: 'task.started', stage: task.id, role: task.role,
          index: 1, total: plan.tasks.length, platform: plan.platform,
          skills: task.skills.map(({ id }) => id), tools: task.tools.map(({ name }) => name) });
        onProgress({ type: 'worker.started', stage: task.id, role: task.role,
          index: 1, total: plan.tasks.length, platform: plan.platform, turn: 1 });
        // Wait for the step's own spinner after its paced heading has drained.
        await waitForFrames(error, 3, error.content.length);
        assert.match(error.content, /\r\u001b\[2K[|/\\-] STEP 1\/\d+ · Discovery/);
        if (stopped === 'cancellation') {
          process.emit('SIGINT');
          assert.equal(signal.aborted, true);
        }
        throw new Error(`Synthetic executor ${stopped}`);
      },
    }), new RegExp(`Synthetic executor ${stopped}`));
    const frames = [...error.content.matchAll(/\r\u001b\[2K([|/\\-]) /g)].map((entry) => entry[1]);
    assert.ok(new Set(frames).size >= 2, 'Loading frames change while the executor is waiting');
    assert.ok(error.content.endsWith('\r\u001b[2K'), 'The final visible loading frame is cleared');
    const finished = output.content + error.content;
    await sleep(250);
    assert.equal(output.content + error.content, finished, 'No loading or queued writes survive rejection');
    for (const signal of ['SIGINT', 'SIGTERM']) assert.equal(process.listenerCount(signal), listeners[signal]);
    assert.equal(readFileSync(path.join(f.root, source), 'utf8'), original);
  });
}

test('--no-animate suppresses loading timers even when both streams are terminals', async (t) => {
  const f = await fixture(t), output = sink(true), error = sink(true);
  await assert.rejects(f.run(['adobe', 'discovery', '--yes', '--no-animate'], { output, error,
    execute: async (plan, _directory, { onProgress }) => {
      onProgress({ type: 'preflight.started', platform: plan.platform });
      await sleep(250);
      throw new Error('Synthetic immediate presentation failure');
    },
  }), /Synthetic immediate presentation failure/);
  assert.doesNotMatch(output.content + error.content, /\u001b|\r/);
  assert.match(error.content, /Checking platform: codex/);
});
