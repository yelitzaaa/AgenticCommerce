import { setTimeout as sleepFor } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const clean = (value) => stripVTControlCharacters(String(value).replace(/\r\n/g, '\n'))
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

function linesOf(value) {
  const text = String(value);
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

function displayWidth(value) {
  let width = 0;
  for (const character of value) {
    if (/\p{Mark}/u.test(character) || character === '\u200d' || character === '\ufe0f') continue;
    const code = character.codePointAt(0);
    width += code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
      || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe19) || (code >= 0xfe30 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)
      || (code >= 0x1f300 && code <= 0x1faff) || code >= 0x20000) ? 2 : 1;
  }
  return width;
}

function clipWidth(value, limit) {
  let text = '', width = 0;
  for (const character of value) {
    const size = displayWidth(character);
    if (width + size > limit) break;
    text += character;
    width += size;
  }
  return text;
}

function frame(title, lines, stream) {
  const plain = [title, ...lines];
  const columns = Number.isFinite(stream.columns) ? Math.floor(stream.columns) : 80;
  if (!stream.isTTY || columns < 40) return plain;
  const width = Math.min(columns, 100), inside = width - 4;
  const content = plain.map((line) => line.replace(/\t/g, '    '));
  if (content.some((line) => displayWidth(line) > inside)) return plain;
  const row = (line) => `│ ${line}${' '.repeat(inside - displayWidth(line))} │`;
  return [`┌${'─'.repeat(width - 2)}┐`, row(content[0]), `├${'─'.repeat(width - 2)}┤`,
    ...content.slice(1).map(row), `└${'─'.repeat(width - 2)}┘`];
}

/** A shared, drainable queue for human terminal presentation. */
export function createTerminalUI({ output, error, json = false, animate = true,
  sleep = sleepFor, delayMs = 45, setIntervalFn = setInterval,
  clearIntervalFn = clearInterval, now = Date.now, spinnerIntervalMs = 100 }) {
  const queue = [];
  const pace = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 45;
  const spinnerEnabled = !json && animate && output.isTTY && error.isTTY;
  const spinnerPace = Number.isFinite(spinnerIntervalMs) ? Math.max(20, spinnerIntervalMs) : 100;
  let waiting = null, failure = null, cancelled = false, closed = false;
  let loading = null, timer = null, visible = false;

  function clearTimer() {
    if (timer !== null) clearIntervalFn(timer);
    timer = null;
  }

  function fail(cause) {
    failure ??= cause;
    queue.length = 0;
    loading = null;
    clearTimer();
  }

  function hideLoading() {
    if (!visible) return;
    visible = false;
    try { error.write('\r\u001b[2K'); } catch (cause) { fail(cause); }
  }

  function pauseLoading() {
    clearTimer();
    hideLoading();
  }

  function stopLoading() {
    loading = null;
    pauseLoading();
  }

  function renderLoading() {
    if (!loading || waiting || queue.length || cancelled || closed || failure) return;
    const columns = Number.isFinite(error.columns) ? Math.max(1, Math.floor(error.columns)) : 80;
    const limit = columns - 1; // Leave the final cell unused to avoid terminal auto-wrap.
    const prefix = `${['|', '/', '-', '\\'][loading.frame++ % 4]} `;
    const suffix = ` (${Math.max(0, Math.floor((now() - loading.started) / 1000))}s)`;
    const label = clipWidth(loading.label, Math.max(0, limit - displayWidth(prefix + suffix)));
    const text = clipWidth(prefix + label + suffix, limit);
    try {
      error.write(`\r\u001b[2K${text}`);
      visible = true;
    } catch (cause) { fail(cause); }
  }

  function resumeLoading() {
    if (!loading || timer !== null || waiting || queue.length || cancelled || closed || failure) return;
    renderLoading();
    if (!loading || failure) return;
    try {
      timer = setIntervalFn(renderLoading, spinnerPace);
      timer?.unref?.();
    } catch (cause) { fail(cause); }
  }

  function startLoading(label, { startedAt } = {}) {
    stopLoading();
    if (!spinnerEnabled || cancelled || closed || failure) return;
    loading = { label: clean(label).replace(/\s+/g, ' ').trim() || 'Working',
      started: Number.isFinite(startedAt) ? Math.min(startedAt, now()) : now(), frame: 0 };
    resumeLoading();
  }

  function drain() {
    if (waiting || failure || cancelled) return;
    if (queue.length) pauseLoading();
    if (failure) return;
    while (queue.length) {
      const line = queue.shift();
      if (line.delay) {
        try {
          waiting = Promise.resolve(sleep(line.delay)).then(() => {
            waiting = null;
            if (!cancelled) line.stream.write(`${line.text}\n`);
            drain();
          }).catch((cause) => {
            waiting = null;
            fail(cause);
          });
        } catch (cause) {
          fail(cause);
        }
        return;
      }
      try {
        line.stream.write(`${line.text}\n`);
      } catch (cause) {
        fail(cause);
        return;
      }
    }
    resumeLoading();
  }

  function enqueue(text, stream, { raw = false } = {}) {
    if (cancelled || closed || failure) return;
    pauseLoading();
    if (failure) return;
    const lines = linesOf(raw ? text : clean(text));
    const totalDelay = !json && animate && stream.isTTY ? Math.min(1000, lines.length * pace) : 0;
    for (let index = 0; index < lines.length; index++) {
      // Distribute a bounded delay even across large reports, without character animation.
      const delay = Math.floor((index + 1) * totalDelay / lines.length)
        - Math.floor(index * totalDelay / lines.length);
      queue.push({ stream, text: lines[index], delay });
    }
    drain();
  }

  async function flush() {
    drain();
    while (waiting) await waiting;
    if (failure) throw failure;
  }

  return {
    write: (text) => enqueue(text, output, { raw: json }),
    notice: (text) => enqueue(text, json ? error : output),
    progress: (text) => enqueue(text, error),
    panel(title, lines = [], { stream = 'output' } = {}) {
      const destination = json || stream === 'error' ? error : stream === 'output' ? output : stream;
      const heading = clean(title), body = (Array.isArray(lines) ? lines : [lines]).flatMap((line) => linesOf(clean(line)));
      enqueue((json ? [heading, ...body] : frame(heading, body, destination)).join('\n'), destination);
    },
    startLoading,
    stopLoading,
    flush,
    async close() { closed = true; stopLoading(); await flush(); },
    cancel() { cancelled = true; closed = true; queue.length = 0; stopLoading(); },
  };
}
