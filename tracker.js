#!/usr/bin/env node
// tracker: the agent's way to read and write workstreams in ~/.claude/tracker/streams.
// The claude-tracker mod's `tracker` tool runs this; it also works from a plain shell.
// Run with no arguments for usage.
const path = require('path');
const { parseArgs } = require('util');
const { execFileSync } = require('child_process');
const store = require('./store');

const U = store.USER;

const USAGE = `tracker <command> [args]   (workstream files: ${store.DIR})

Agent commands:
  where [--session ID] [--json]       the workstream this repo/branch/session is on, and what waits on ${U}
  list                                every workstream, one line each
  show <ws>                           the workstream's JSON
  new <ws> --title T --goal G [--plan P] [--pr X] [--session ID]
                                      start a workstream for this repo + branch (and pin this session)
  use <ws> --session ID               pin this session to an existing workstream
  edit <ws> [--title T] [--goal G] [--status active|paused|done] [--plan P] [--pr X]
  task <ws> "title" [--parent T3] [--detour] [--note N] [--doing]
                                      add a task (a child with --parent); prints its id
  set <ws> <task> todo|doing|done|dropped [--note N]
  verified <ws> <task> --evidence "what you ran and what it showed"
                                      you verified it yourself (tests, typecheck, browser/Maestro run): done
  test <ws> <task> --why W --step S [--step S…] [--where W] [--expect E]
                                      ask ${U} to test it; --why says what an agent cannot check
                                      (their judgment, access an agent lacks, or they asked to see it)
  untest <ws> <task>                  take a test request back from ${U} to verify it yourself
  ask <ws> "question" --opt "A: label" --opt "B: label" [--context C] [--task T3]
                                      ask ${U} to decide; prints the decision id
  heard <ws> <D-n> "answer" --quote "their exact words"
                                      ${U} answered it in chat: record it, quoting them verbatim
  acted <ws> <D-n>                    you have acted on ${U}'s answer; stop listing it

${U}'s commands (the web page and the pane use these; the agent must not):
  answer <ws> <D-n> "answer"
  verify <ws> <task> passed|failed ["note"]`;

function git(cwd, ...args) {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}

// repoPath is the main checkout (the same for every worktree of a repo); worktree is set
// only when the session runs in a linked worktree.
function gitContext(cwd) {
  const common = git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  const repoPath = common ? path.dirname(common) : null;
  return {
    repoPath,
    repo: repoPath ? path.basename(repoPath) : path.basename(cwd),
    branch: git(cwd, 'branch', '--show-current') || null,
    worktree: top && repoPath && top !== repoPath ? top : null,
  };
}

// A session pinned with `use`/`new` wins. Otherwise, only inside a linked worktree (whose branch
// belongs to one piece of work), the one open workstream on this repo + branch. The main checkout
// sits on a shared base branch that many workstreams use, so there a session
// must be pinned rather than guessed into someone else's workstream.
function resolve(ctx, sessionId) {
  const open = store.readStreams().filter((s) => !s.error && s.status !== 'done');
  const pinned = sessionId && open.find((s) => (s.sessions || []).includes(sessionId));
  if (pinned) return { stream: pinned, candidates: [] };
  const onBranch = open.filter((s) => s.repoPath === ctx.repoPath && s.branch === ctx.branch);
  if (!ctx.worktree) return { stream: null, candidates: onBranch };
  return onBranch.length === 1 ? { stream: onBranch[0], candidates: [] } : { stream: null, candidates: onBranch };
}

function waitingOnUser(s) {
  const tasks = store.allTasks(s.tasks);
  return {
    failed: tasks.filter((t) => t.verify?.status === 'failed'),
    decide: (s.decisions || []).filter((d) => !d.answer),
    test: tasks.filter((t) => t.verify?.status === 'needed'),
  };
}

function describe(ctx, { stream, candidates }) {
  const lines = [`Repo ${ctx.repoPath || '(not git)'} · branch ${ctx.branch || '-'}${ctx.worktree ? ` · worktree ${ctx.worktree}` : ''}.`];
  if (!stream) {
    lines.push(candidates.length
      ? `This session is not pinned, which is fine until there are tasks to track or ${U} asks. Open workstreams on this branch: ${candidates.map((s) => `${s.id} (${s.title})`).join(', ')}. To link, \`use\` one if it is this work, or start one with \`new\`.`
      : `No workstream for this session, which is fine until there are tasks to track or ${U} asks. To link, start one with \`new\` or \`use\` an existing one (\`list\`).`);
    return lines.join('\n');
  }
  const leaves = store.leaves(stream.tasks).filter((t) => t.status !== 'dropped');
  const now = store.currentPath(stream.tasks);
  const w = waitingOnUser(stream);
  lines.push(`Workstream ${stream.id}: ${stream.title}. Goal: ${stream.goal}`);
  lines.push(`Progress ${leaves.filter(store.isDone).length}/${leaves.length}. Now: ${now ? now.map((t) => `${t.id} ${t.title}`).join(' > ') : 'nothing marked doing'}.`);
  if (w.failed.length) lines.push(`FAILED ${U}'s test, fix first: ${w.failed.map((t) => `${t.id} ${t.title}: ${t.verify.note}`).join('; ')}`);
  if (w.decide.length) lines.push(`Waiting on ${U} to decide: ${w.decide.map((d) => `${d.id} ${d.question}`).join('; ')}`);
  if (w.test.length) lines.push(`Waiting on ${U} to test: ${w.test.map((t) => `${t.id} ${t.title}`).join('; ')}`);
  const answered = (stream.decisions || []).filter((d) => d.answer && !d.actedOn);
  if (answered.length) lines.push(`Answered, not yet acted on: ${answered.map((d) => `${d.id} → ${d.answer}`).join('; ')}`);
  const isFinished = leaves.length > 0 && leaves.every(store.isDone) && !w.failed.length && !w.decide.length && !w.test.length && !answered.length;
  if (isFinished) lines.push(`Every task is done and nothing waits on ${U}: if the goal is met, close it with \`edit ${stream.id} --status done\`.`);
  return lines.join('\n');
}

const nextDecisionId = () => `D-${Math.max(0, ...store.readStreams().flatMap((s) => (s.decisions || []).map((d) => Number(String(d.id).replace(/\D/g, '')) || 0))) + 1}`;

function addSession(s, sessionId) {
  if (!sessionId) return;
  for (const other of store.readStreams()) {
    if (other.id !== s.id && (other.sessions || []).includes(sessionId)) {
      store.updateStream(other.id, (o) => { o.sessions = o.sessions.filter((x) => x !== sessionId); });
    }
  }
  s.sessions = [...new Set([...(s.sessions || []), sessionId])].slice(-20);
}

function run(argv, cwd = process.cwd()) {
  const { values: o, positionals: [cmd, ...p] } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      session: { type: 'string' }, json: { type: 'boolean' }, title: { type: 'string' }, goal: { type: 'string' },
      plan: { type: 'string' }, pr: { type: 'string' }, status: { type: 'string' }, parent: { type: 'string' },
      detour: { type: 'boolean' }, note: { type: 'string' }, doing: { type: 'boolean' }, where: { type: 'string' },
      expect: { type: 'string' }, context: { type: 'string' }, task: { type: 'string' },
      why: { type: 'string' }, evidence: { type: 'string' }, quote: { type: 'string' },
      step: { type: 'string', multiple: true }, opt: { type: 'string', multiple: true }, cwd: { type: 'string' },
    },
  });
  cwd = o.cwd || cwd;
  const need = (n, what) => { if (p.length < n) throw new Error(`Missing ${what}.\n\n${USAGE}`); };

  switch (cmd) {
    case 'where': {
      const ctx = gitContext(cwd);
      const r = resolve(ctx, o.session);
      if (!o.json) return describe(ctx, r);
      const others = store.readStreams()
        .filter((s) => !s.error && s.status !== 'done' && s.id !== r.stream?.id)
        .map((s) => { const w = waitingOnUser(s); return { id: s.id, title: s.title, waiting: w.decide.length + w.test.length }; })
        .filter((s) => s.waiting);
      return JSON.stringify({ ...ctx, user: U, stream: r.stream, candidates: r.candidates.map((s) => s.id), others, text: describe(ctx, r) });
    }
    case 'list':
      return store.readStreams().map((s) => {
        const w = s.error ? null : waitingOnUser(s);
        return `${s.id.padEnd(28)} ${String(s.status).padEnd(7)} ${s.branch || '-'}  ${s.title}${w && w.decide.length + w.test.length ? `  [${w.decide.length} decide, ${w.test.length} test]` : ''}`;
      }).join('\n') || '(no workstreams)';
    case 'show':
      need(1, 'workstream id');
      return JSON.stringify(store.readStream(p[0]), null, 2);
    case 'new': {
      need(1, 'workstream id');
      if (!o.title || !o.goal) throw new Error('new needs --title and --goal');
      const ctx = gitContext(cwd);
      const s = { id: p[0], title: o.title, goal: o.goal, status: 'active', ...ctx, plan: o.plan, pr: o.pr, sessions: [], tasks: [], decisions: [], createdAt: new Date().toISOString() };
      try { store.readStream(p[0]); throw new Error(`Workstream ${p[0]} already exists; use \`use\``); } catch (err) { if (err.code !== 'ENOENT') throw err; }
      addSession(s, o.session);
      store.writeStream(s);
      return `Created ${p[0]} on ${ctx.repo} ${ctx.branch || ''}`;
    }
    case 'use':
      need(1, 'workstream id');
      if (!o.session) throw new Error('use needs --session');
      store.updateStream(p[0], (s) => addSession(s, o.session));
      return `This session is now on ${p[0]}`;
    case 'edit':
      need(1, 'workstream id');
      if (o.status && !['active', 'paused', 'done'].includes(o.status)) throw new Error(`Bad status: ${o.status}`);
      store.updateStream(p[0], (s) => { for (const k of ['title', 'goal', 'status', 'plan', 'pr']) if (o[k] !== undefined) s[k] = o[k]; });
      return `Updated ${p[0]}`;
    case 'task': {
      need(2, 'workstream id and title');
      let id;
      store.updateStream(p[0], (s) => {
        const parent = o.parent ? store.findTask(s, o.parent) : null;
        if (o.parent && !parent) throw new Error(`No task ${o.parent}`);
        const siblings = parent ? (parent.children ||= []) : (s.tasks ||= []);
        const n = Math.max(0, ...siblings.map((t) => Number(t.id.split('.').pop().replace(/\D/g, '')) || 0)) + 1;
        id = parent ? `${parent.id}.${n}` : `T${n}`;
        siblings.push({ id, title: p[1], status: o.doing ? 'doing' : 'todo', ...(o.detour && { detour: true }), ...(o.note && { note: o.note }) });
      });
      return id;
    }
    case 'set':
      need(3, 'workstream id, task id and status');
      if (!['todo', 'doing', 'done', 'dropped'].includes(p[2])) throw new Error(`Bad status: ${p[2]}`);
      store.updateStream(p[0], (s) => {
        const t = store.findTask(s, p[1]);
        if (!t) throw new Error(`No task ${p[1]}`);
        t.status = p[2];
        if (o.note) t.note = o.note;
      });
      return `${p[1]} → ${p[2]}`;
    case 'verified':
      need(2, 'workstream id and task id');
      if (!o.evidence?.trim()) throw new Error('verified needs --evidence: the commands or flows you ran and what they showed');
      store.updateStream(p[0], (s) => {
        const t = store.findTask(s, p[1]);
        if (!t) throw new Error(`No task ${p[1]}`);
        t.status = 'done';
        t.verified = { by: 'agent', evidence: o.evidence.trim(), at: new Date().toISOString() };
        // A fix for a test the user failed keeps their note, so the page still shows what broke.
        if (t.verify?.status === 'failed') t.verified.fixed = `${U}'s test failed: ${t.verify.note}`;
        if (['needed', 'failed'].includes(t.verify?.status)) delete t.verify;
      });
      return `${p[1]} verified by agent and done`;
    case 'test':
      need(2, 'workstream id and task id');
      // Asking the user is the exception: the agent must say what it cannot check itself.
      if (!o.why?.trim()) throw new Error(`test needs --why: what an agent cannot check here (${U}'s judgment, access an agent lacks, or they asked to see it). If you can check it, verify it and use \`verified\` instead.`);
      if (!o.step?.length) throw new Error('test needs at least one --step');
      store.updateStream(p[0], (s) => {
        const t = store.findTask(s, p[1]);
        if (!t) throw new Error(`No task ${p[1]}`);
        t.status = 'done';
        t.verify = { status: 'needed', why: o.why.trim(), steps: o.step, ...(o.where && { where: o.where }), ...(o.expect && { expect: o.expect }) };
      });
      return `${p[1]} is waiting on ${U}'s test`;
    case 'untest':
      need(2, 'workstream id and task id');
      store.updateStream(p[0], (s) => {
        const t = store.findTask(s, p[1]);
        if (t?.verify?.status !== 'needed') throw new Error(`${p[1]} is not waiting on ${U}'s test`);
        delete t.verify;
        t.status = 'doing';
      });
      return `${p[1]} taken back: verify it yourself, then \`verified\``;
    case 'ask': {
      need(2, 'workstream id and question');
      const options = (o.opt || []).map((x) => {
        const m = x.match(/^\s*([A-Za-z0-9]+)\s*[:.)]\s*(.+)$/);
        if (!m) throw new Error(`--opt must look like "A: label", got "${x}"`);
        return { key: m[1].toUpperCase(), label: m[2].trim() };
      });
      const id = nextDecisionId();
      store.updateStream(p[0], (s) => {
        if (o.task && !store.findTask(s, o.task)) throw new Error(`No task ${o.task}`);
        (s.decisions ||= []).push({ id, question: p[1], ...(o.context && { context: o.context }), options, ...(o.task && { taskId: o.task }), answer: null, answeredAt: null });
      });
      return id;
    }
    case 'acted':
      need(2, 'workstream id and decision id');
      store.updateStream(p[0], (s) => {
        const d = (s.decisions || []).find((x) => x.id === p[1]);
        if (!d?.answer) throw new Error(`${p[1]} has no answer yet`);
        d.actedOn = true;
      });
      return `${p[1]} marked acted on`;
    case 'heard':
      need(3, 'workstream id, decision id and answer');
      if (!o.quote?.trim()) throw new Error(`heard needs --quote: ${U}'s exact words from the chat. If they have not answered it, ask them instead.`);
      store.answerDecision(p[0], p[1], p[2], o.quote.trim());
      return `${p[1]} answered in chat`;
    case 'answer':
      need(3, 'workstream id, decision id and answer');
      store.answerDecision(p[0], p[1], p[2]);
      return `${p[1]} answered`;
    case 'verify':
      need(3, 'workstream id, task id and passed|failed');
      store.recordTest(p[0], p[1], p[2], p[3]);
      return `${p[1]} ${p[2]}`;
    default:
      return USAGE;
  }
}

if (require.main === module) {
  try {
    console.log(run(process.argv.slice(2)));
  } catch (err) {
    console.error(`tracker: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { run };
