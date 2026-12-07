// The one place workstream files are read and written. server.js, tracker.js (the CLI the
// agent and the mod use) and remind.js all go through here.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const DIR = process.env.TRACKER_DIR || path.join(os.homedir(), '.claude/tracker/streams');
const ID = /^[a-z0-9][a-z0-9-]*$/;

// Whose tracker this is, named in the agent's instructions: TRACKER_USER, else the first name in
// `git config user.name`, else "the user".
function readGitFirstName() {
  try {
    return execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/)[0];
  } catch { return ''; } // no git or no name set: fall back below
}
const USER = process.env.TRACKER_USER || readGitFirstName() || 'the user';

fs.mkdirSync(DIR, { recursive: true });

const fileFor = (id) => {
  if (!ID.test(id)) throw new Error(`Bad workstream id "${id}": use lowercase letters, digits and dashes`);
  return path.join(DIR, `${id}.json`);
};

function readStreams() {
  return fs.readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const id = f.slice(0, -5);
      try {
        return { ...JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')), id };
      } catch (err) {
        return { id, title: f, error: `Unreadable JSON: ${err.message}`, tasks: [], decisions: [] };
      }
    });
}

function readStream(id) {
  return { ...JSON.parse(fs.readFileSync(fileFor(id), 'utf8')), id };
}

// Write to a temp file and rename, so a reader never sees half a file.
function writeStream(stream) {
  const { id, ...body } = stream;
  const file = fileFor(id);
  body.updatedAt = new Date().toISOString();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return { ...body, id };
}

// Re-read right before writing and apply one change, so an edit another session made a moment
// ago survives. ponytail: no lock; two writes to the same file in the same millisecond can still
// lose one. Add an O_EXCL lock file if that ever shows up.
function updateStream(id, change) {
  const stream = readStream(id);
  change(stream);
  return writeStream(stream);
}

function allTasks(tasks, out = []) {
  for (const t of tasks || []) { out.push(t); allTasks(t.children, out); }
  return out;
}
const findTask = (stream, taskId) => allTasks(stream.tasks).find((t) => t.id === taskId) || null;
const leaves = (tasks, out = []) => {
  for (const t of tasks || []) (t.children?.length ? leaves(t.children, out) : out.push(t));
  return out;
};
// Built but untested (or failed its test) is not done yet.
const isDone = (t) => t.status === 'done' && !['needed', 'failed'].includes(t.verify?.status);
// Deepest task marked "doing", with the path to it.
function currentPath(tasks, trail = []) {
  for (const t of tasks || []) {
    if (t.status === 'doing') return currentPath(t.children, [...trail, t]) || [...trail, t];
  }
  return null;
}

// The user's two actions. Only the web page and the mod's pane call these, never the agent, except
// that the agent records an answer the user gave in chat (`heard`), passing their words as `quote`.
function answerDecision(id, decisionId, answer, quote) {
  return updateStream(id, (s) => {
    const d = (s.decisions || []).find((x) => x.id === decisionId);
    if (!d) throw new Error(`No decision ${decisionId} in ${id}`);
    const text = typeof answer === 'string' ? answer.trim() : '';
    d.answer = text || null;
    d.answeredAt = text ? new Date().toISOString() : null;
    if (text && quote) d.via = { from: 'chat', quote };
    else delete d.via;
  });
}

function recordTest(id, taskId, result, note) {
  if (!['passed', 'failed'].includes(result)) throw new Error(`Bad result: ${result}`);
  return updateStream(id, (s) => {
    const t = findTask(s, taskId);
    if (!t?.verify) throw new Error(`Task ${taskId} is not waiting on a test`);
    t.verify.status = result;
    t.verify.note = typeof note === 'string' && note.trim() ? note.trim() : null;
    t.verify.at = new Date().toISOString();
  });
}

// The user closes, pauses or reopens a workstream from the page, e.g. when its session is gone.
function setStatus(id, status) {
  if (!['active', 'paused', 'done'].includes(status)) throw new Error(`Bad status: ${status}`);
  return updateStream(id, (s) => {
    s.status = status;
    s.statusSetBy = 'user';
  });
}

module.exports = {
  USER,
  DIR, readStreams, readStream, writeStream, updateStream,
  allTasks, findTask, leaves, isDone, currentPath, answerDecision, recordTest, setStatus,
};
