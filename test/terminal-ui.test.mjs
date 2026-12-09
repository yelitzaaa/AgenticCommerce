import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalUI } from '../src/terminal-ui.mjs';

function fixture(options = {}) {
  const events = [], waits = [];
  const stream = (name, isTTY = true) => ({ isTTY, columns: 60,
    write: (text) => events.push([name, text]) });
  const output = stream('out', options.tty ?? true), error = stream('err', options.tty ?? true);
  const ui = createTerminalUI({ output, error, sleep: async (ms) => { waits.push(ms); }, ...options });
  return { ui, output, error, events, waits, text: () => events.map(([, text]) => text).join('') };
}

test('TTY output arrives line by line in shared stdout and stderr order', async () => {
  const f = fixture();
  f.ui.write('First\nSecond');
  f.ui.progress('Third');
  f.ui.notice('Fourth\n');
  assert.deepEqual(f.events, []);
  await f.ui.flush();
  assert.deepEqual(f.events, [['out', 'First\n'], ['out', 'Second\n'], ['err', 'Third\n'], ['out', 'Fourth\n']]);
  assert.deepEqual(f.waits, [45, 45, 45, 45]);
});

test('nonTTY output is immediate plain text with no pacing', async () => {
  const f = fixture({ tty: false });
  f.ui.panel('Discovery', ['Choose project', 'Choose source']);
  f.ui.progress('Tokens unavailable');
  assert.equal(f.text(), 'Discovery\nChoose project\nChoose source\nTokens unavailable\n');
  await f.ui.flush();
  assert.deepEqual(f.waits, []);
});

test('JSON keeps stdout payload intact and all human presentation on stderr unpaced', async () => {
  const f = fixture({ json: true });
  const payload = JSON.stringify({ value: 'literal \u009b and \u200d' });
  f.ui.write(payload);
  f.ui.notice('Notice');
  f.ui.panel('Discovery', ['Details']);
  f.ui.progress('Usage unavailable');
  assert.deepEqual(f.events, [['out', `${payload}\n`], ['err', 'Notice\n'], ['err', 'Discovery\n'],
    ['err', 'Details\n'], ['err', 'Usage unavailable\n']]);
  await f.ui.flush();
  assert.deepEqual(f.waits, []);
});

test('TTY panels have aligned Unicode borders constrained to the terminal', async () => {
  const f = fixture();
  f.output.columns = 45;
  f.ui.panel('Discovery', ['Project: demo', 'ERP: unknown']);
  await f.ui.flush();
  const lines = f.text().trimEnd().split('\n');
  assert.match(lines[0], /^┌─+┐$/);
  assert.match(lines.at(-1), /^└─+┘$/);
  assert.ok(lines.every((line) => [...line].length === 45));
  assert.match(lines[1], /Discovery/);
  assert.match(lines[3], /Project: demo/);
});

test('narrow terminals and long copyable commands fall back to plain lines', async () => {
  for (const columns of [30, 60]) {
    const f = fixture();
    f.output.columns = columns;
    const command = 'cd "/tmp/a synthetic checkout with a long name containing spaces"';
    f.ui.panel('Next', [command]);
    await f.ui.flush();
    assert.equal(f.text(), `Next\n${command}\n`);
  }
});

test('animation may be disabled without disabling a TTY frame', async () => {
  const f = fixture({ animate: false });
  f.ui.panel('Ready', ['No delay']);
  assert.match(f.text(), /^┌/);
  await f.ui.flush();
  assert.deepEqual(f.waits, []);
});

test('a large report has at most one second of requested pacing', async () => {
  const f = fixture();
  f.ui.write(Array.from({ length: 2000 }, (_, index) => `Line ${index}`).join('\n'));
  await f.ui.flush();
  assert.equal(f.events.length, 2000);
  assert.equal(f.waits.reduce((total, value) => total + value, 0), 1000);
});

test('human output strips ANSI, OSC, carriage returns and unsafe controls', async () => {
  const f = fixture({ animate: false });
  f.ui.write('\u001b[31mRed\u001b[0m\r\n\u001b]0;title\u0007Safe\u0000\b\u009b');
  f.ui.progress('Progress\rRewrite\u001b[2J');
  assert.equal(f.text(), 'Red\nSafe\nProgressRewrite\n');
  await f.ui.flush();
});

test('cancel discards pending output and flush settles an active delay', async () => {
  let release;
  const f = fixture({ sleep: () => new Promise((resolve) => { release = resolve; }) });
  f.ui.write('First\nSecond');
  f.ui.cancel();
  f.ui.notice('Ignored');
  release();
  await f.ui.flush();
  assert.deepEqual(f.events, []);
});

test('flush surfaces stream and sleep errors without an unhandled rejection', async () => {
  for (const fromStream of [false, true]) {
    const failure = new Error('Presentation failed');
    const f = fixture({ sleep: async () => { if (!fromStream) throw failure; } });
    if (fromStream) f.output.write = () => { throw failure; };
    f.ui.write('First\nSecond');
    await assert.rejects(f.ui.flush(), (error) => error === failure);
    assert.deepEqual(f.events, []);
  }
});

function loadingFixture(options = {}) {
  let time = 0, nextId = 0;
  const timers = new Map(), intervals = [];
  const f = fixture({ now: () => time,
    setIntervalFn(callback, delay) { const id = nextId++; timers.set(id, callback); intervals.push(delay); return id; },
    clearIntervalFn(id) { timers.delete(id); }, ...options });
  return { ...f, timers, intervals, advance(ms) { time += ms; for (const tick of [...timers.values()]) tick(); } };
}

test('loading rotates stderr frames with real elapsed time and resets for a new phase', async () => {
  const f = loadingFixture();
  f.ui.startLoading('Waiting for worker');
  assert.deepEqual(f.events, [['err', '\r\u001b[2K| Waiting for worker (0s)']]);
  f.advance(2400);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K/ Waiting for worker (2s)');
  f.advance(100);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K- Waiting for worker (2s)');
  const stale = [...f.timers.values()][0];
  f.ui.startLoading('Next phase');
  assert.deepEqual(f.events.slice(-2), [['err', '\r\u001b[2K'], ['err', '\r\u001b[2K| Next phase (0s)']]);
  assert.equal(f.timers.size, 1);
  await f.ui.flush(); // An active loading indicator must not keep flush pending.
  f.ui.stopLoading();
  const count = f.events.length;
  stale();
  f.advance(2000);
  assert.equal(f.events.length, count);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K');
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.intervals, [100, 100]);
  assert.ok(f.events.every(([stream]) => stream === 'err'));
});

test('loading is suppressed for JSON, pipes, either nonTTY stream, and disabled animation', async () => {
  for (const options of [{ json: true }, { tty: false }, { animate: false },
    { output: { isTTY: false, write() { assert.fail('Unexpected output'); } } },
    { error: { isTTY: false, write() { assert.fail('Unexpected output'); } } }]) {
    const f = loadingFixture(options);
    f.ui.startLoading('Worker');
    f.advance(1000);
    await f.ui.flush();
    f.ui.stopLoading();
    assert.deepEqual(f.events, []);
    assert.equal(f.timers.size, 0);
  }
});

test('step elapsed time carries across model activity and broker phases', async () => {
  const f = loadingFixture();
  f.ui.startLoading('Waiting for model', { startedAt: 0 });
  f.advance(2400);
  f.ui.startLoading('Model session started', { startedAt: 0 });
  assert.match(f.events.at(-1)[1], /Model session started \(2s\)$/);
  f.advance(1000);
  f.ui.startLoading('Reading source', { startedAt: 0 });
  assert.match(f.events.at(-1)[1], /Reading source \(3s\)$/);
  await f.ui.close();
});

test('loading sanitizes and clips its label to the current stderr width without wrapping', async () => {
  const f = loadingFixture();
  f.error.columns = 20;
  f.ui.startLoading('\u001b[31mWide\u001b[0m\r\nLabel\twith many words\u0000');
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K| Wide Label w (0s)');
  f.error.columns = 13;
  f.advance(1000);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K/ Wide  (1s)');
  f.error.columns = 3;
  f.advance(1000);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K- ');
  f.ui.startLoading('界界界界界界');
  f.error.columns = 14;
  f.advance(1000);
  assert.equal(f.events.at(-1)[1], '\r\u001b[2K/ 界界界 (1s)');
  await f.ui.close();
});

test('loading clears and pauses while shared stdout and stderr lines drain, then resumes', async () => {
  const releases = [];
  const f = loadingFixture({ sleep: () => new Promise((resolve) => releases.push(resolve)) });
  f.ui.startLoading('First phase');
  const stale = [...f.timers.values()][0];
  f.ui.write('First\nSecond');
  f.ui.progress('Third');
  f.ui.startLoading('Next phase');
  assert.deepEqual(f.events, [['err', '\r\u001b[2K| First phase (0s)'], ['err', '\r\u001b[2K']]);
  assert.equal(f.timers.size, 0);
  stale();
  f.advance(2000);
  assert.equal(f.events.length, 2);
  for (let index = 0; index < 3; index++) {
    releases.shift()();
    await Promise.resolve();
  }
  await f.ui.flush();
  assert.deepEqual(f.events.slice(2), [['out', 'First\n'], ['out', 'Second\n'], ['err', 'Third\n'],
    ['err', '\r\u001b[2K| Next phase (2s)']]);
  assert.equal(f.timers.size, 1);
  await f.ui.close();
  const count = f.events.length;
  f.ui.startLoading('Ignored after close');
  f.advance(1000);
  assert.equal(f.events.length, count);
  assert.equal(f.timers.size, 0);
});

test('cancel stops loading and pending output without a late redraw', async () => {
  let release;
  const f = loadingFixture({ sleep: () => new Promise((resolve) => { release = resolve; }) });
  f.ui.startLoading('Worker');
  const stale = [...f.timers.values()][0];
  f.ui.write('Pending');
  f.ui.cancel();
  release();
  await f.ui.flush();
  const count = f.events.length;
  stale();
  f.ui.startLoading('Ignored after cancel');
  f.advance(2000);
  assert.equal(f.events.length, count);
  assert.equal(f.timers.size, 0);
  assert.ok(!f.text().includes('Pending'));
});

test('loading and queued stream errors stop timers and are surfaced by flush', async () => {
  for (const phase of ['frame', 'clear', 'queued', 'sleep']) {
    const failure = new Error(`Failed ${phase}`);
    const f = loadingFixture({ sleep: async () => { if (phase === 'sleep') throw failure; } });
    f.ui.startLoading('Worker');
    const stale = [...f.timers.values()][0];
    if (phase === 'frame' || phase === 'clear') f.error.write = () => { throw failure; };
    if (phase === 'queued') f.output.write = () => { throw failure; };
    if (phase === 'frame') f.advance(1000);
    else f.ui.write('First\nSecond');
    await assert.rejects(f.ui.flush(), (cause) => cause === failure);
    const count = f.events.length;
    stale();
    f.advance(1000);
    f.ui.stopLoading();
    assert.equal(f.timers.size, 0);
    assert.equal(f.events.length, count);
  }
});
