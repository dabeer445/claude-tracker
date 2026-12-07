// Nags the user about everything waiting on them (open decisions, tests to run) until they act.
// One schedule for all of it, not one per item, so three busy workstreams make one notification:
// anything new rings at once; otherwise the whole set rings again after 1, 2, 3, 5, 10, 15 and 30
// minutes, then every 30. When nothing is waiting the schedule resets.
const fs = require('fs');
const { execFile } = require('child_process');
const { allTasks } = require('./store');

const GAPS_MIN = [1, 2, 3, 5, 10, 15, 30];
const gapMs = (timesRung) => GAPS_MIN[Math.min(timesRung - 1, GAPS_MIN.length - 1)] * 60_000;
// launchd starts us without Homebrew on PATH, so look terminal-notifier up by its full path.
const NOTIFIER = ['/opt/homebrew/bin/terminal-notifier', '/usr/local/bin/terminal-notifier'].find((p) => fs.existsSync(p));
const PAGE = `http://localhost:${process.env.PORT || 4999}`;

// Everything waiting on the user, across every workstream that isn't finished.
function pendingItems(streams) {
  const items = [];
  for (const s of streams) {
    if (s.error || s.status === 'done') continue;
    for (const d of s.decisions || []) {
      if (!d.answer) items.push({ key: `${s.id}:d:${d.id}`, stream: s.title, kind: 'decide' });
    }
    for (const t of allTasks(s.tasks)) {
      if (t.verify?.status === 'needed') items.push({ key: `${s.id}:t:${t.id}`, stream: s.title, kind: 'test' });
    }
  }
  return items;
}

// Whether to ring now. `state` is { times, last, seen } and is updated in place: `seen` holds the
// keys already announced, so only a genuinely new item jumps the schedule.
function shouldRing(items, state, now) {
  if (!items.length) {
    Object.assign(state, { times: 0, last: 0, seen: new Set() });
    return false;
  }
  const hasNew = items.some((i) => !state.seen.has(i.key));
  state.seen = new Set(items.map((i) => i.key));
  if (hasNew) {
    Object.assign(state, { times: 1, last: now });
    return true;
  }
  if (now - state.last < gapMs(state.times)) return false;
  Object.assign(state, { times: state.times + 1, last: now });
  return true;
}

// "Sketch F7: 1 to decide, 6 to test · Security: 2 to decide"
function summary(items) {
  const by = new Map();
  for (const i of items) {
    const c = by.get(i.stream) || { decide: 0, test: 0 };
    c[i.kind] += 1;
    by.set(i.stream, c);
  }
  return [...by].map(([stream, c]) =>
    `${stream}: ${[c.decide && `${c.decide} to decide`, c.test && `${c.test} to test`].filter(Boolean).join(', ')}`).join(' · ');
}

const quote = (s) => `"${s.replace(/["\\]/g, '\\$&')}"`;

function notifyWithOsascript(title, message) {
  const script = `display notification ${quote(message)} with title ${quote(title)} sound name "Glass"`;
  execFile('osascript', ['-e', script], (err) => {
    if (err) console.error('[tracker] osascript notification failed:', err.message);
  });
}

// Clicking it opens the tracker page; the group id makes each notification replace the last.
function notify(items) {
  const title = `Claude needs you (${items.length})`;
  const message = summary(items);
  if (!NOTIFIER) return notifyWithOsascript(title, message);
  const args = ['-title', title, '-message', message, '-sound', 'Glass', '-group', 'claude-tracker', '-open', PAGE];
  execFile(NOTIFIER, args, (err) => {
    if (!err) return;
    // terminal-notifier refuses until macOS grants it notification permission; still ring rather
    // than go silent, and say so in server.log.
    console.error('[tracker] terminal-notifier failed, using osascript:', err.message.trim());
    notifyWithOsascript(title, message);
  });
}

function startReminders(readStreams, everyMs = 15_000) {
  const state = { times: 0, last: 0, seen: new Set() };
  const tick = () => {
    try {
      const items = pendingItems(readStreams());
      if (shouldRing(items, state, Date.now())) notify(items);
    } catch (err) {
      console.error('[tracker] reminder scan failed:', err.message);
    }
  };
  tick();
  return setInterval(tick, everyMs);
}

module.exports = { startReminders, pendingItems, shouldRing, summary, gapMs };
