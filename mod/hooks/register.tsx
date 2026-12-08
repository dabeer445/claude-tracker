import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Decision, Task, View } from '../types'
import { newsItems, toAnnounce, wakeText } from './news'

// The mod is a thin shell over ~/.claude/tracker/tracker.js: every read and write goes through
// that CLI, so the web page, the reminders and every session share one set of files and rules.
const PANE = 'tracker'
const TOOL = 'mcp__workstream-tracker__tracker'
const PAGE = 'http://localhost:4999'
// The user's actions: the pane runs them, the agent's tool refuses them.
const HUMAN_ONLY = new Set(['answer', 'verify'])
// Commands that need to know which session is asking (pinning and lookup).
const WITH_SESSION = new Set(['where', 'new', 'use'])

const view = atom({ plugin: 'workstream-tracker', key: 'view' } as const, null, { shape: 'view-1' })
const lastError = atom({ plugin: 'workstream-tracker', key: 'error' } as const, null)
const announced = atom({ plugin: 'workstream-tracker', key: 'announced' } as const, null)

const rules = (name: string) => `## Workstream tracker
Work is tracked across sessions with the \`${TOOL}\` tool (args [] prints usage). ${name} sees it in a pane and at ${PAGE}.
- A session needs no workstream by default: questions, status checks and one-off work stay unlinked, and you don't read other workstreams to answer them. Link only when ${name} asks or when there are tasks to track: pin the existing workstream if it is this work (\`use\`, see \`list\`), or start one (\`new\`). Say so in your reply when you link. Once linked, stay on that one workstream.
- On a workstream, add tasks as you plan them and mark the one you are on \`doing\`. Anything you find along the way that is not the current task goes in as a \`--detour\` subtask; when it is finished or parked, say which task you are returning to.
- Verify your own work before calling it done: run the tests, typecheck and lint, drive UI changes in a browser (chrome-devtools) or on a device (Maestro) in a subagent, and run the QC or review skill where one applies. Then \`verified\` the task with \`--evidence\` naming what you ran and what it showed.
- Ask ${name} to \`test\` only what an agent cannot settle: their judgment (look, feel, wording, whether the behaviour is right for the product), access an agent lacks (a real device, a production account, a third-party dashboard), or something they asked to see. \`--why\` says which, with exact steps and what they should see. If an open test request is something you can check, \`untest\` it and verify it yourself.
- Questions for ${name} go in with \`ask\` (options A/B/…) as well as in your reply, naming the id. If ${name} answers one in chat, record it with \`heard\` and \`--quote\` their exact words; never answer a decision they have not answered, and never record a test yourself.
- Act on a failed test or an answered decision before new work, then mark the decision \`acted\`.
- When every task is done and nothing waits on ${name}, tell them the goal is met and close the workstream with \`edit <ws> --status done\`. If the work stops unfinished, \`--status paused\` with a note on the current task saying where it stopped.`

// Module memory: the last `where` output (to skip identical redraws) and the news keys held back
// one check so answers given seconds apart share one wake-up. A reload resets both harmlessly.
const cached = { json: '', held: [] as string[] }

async function firstExisting($: EngineInterface, paths: string[]) {
  for (const p of paths) if (await $.fs.exists(p)) return p
  return undefined
}

async function cli($: EngineInterface, args: string[]) {
  const home = await $.env.get('HOME')
  // The VS Code extension can start without ~/.local/bin on PATH, so find node by its full path.
  const node = (await firstExisting($, [`${home}/.local/bin/node`, '/opt/homebrew/bin/node', '/usr/local/bin/node'])) ?? 'node'
  const cwd = await $.session.cwd()
  return $.process.run([node, `${home}/.claude/tracker/tracker.js`, ...args, '--cwd', cwd], { timeoutMs: 20_000 })
}

async function refresh($: EngineInterface) {
  const r = await cli($, ['where', '--json', '--session', await $.session.id()])
  if (r.exitCode !== 0) {
    await update($, lastError, () => r.stderr.trim() || `tracker exited ${r.exitCode}`)
    return
  }
  // Redraw only when something changed; the timer runs every few seconds.
  if (r.stdout !== cached.json) {
    cached.json = r.stdout
    await update($, lastError, () => null)
    await update($, view, () => JSON.parse(r.stdout) as View)
  }
  await wakeOnNews($)
}

// When the user answers a decision or fails a test on this session's workstream, start a turn so
// the session acts without them having to visit it. $.prompt.submit waits until the session is
// idle. What is already there when the session starts is seeded as announced: the system-prompt
// section shows it, so the first prompt picks it up and the session never starts on its own.
async function wakeOnNews($: EngineInterface) {
  const v = await read($, view)
  const items = newsItems(v)
  const seen = await read($, announced)
  if (seen === null) {
    await update($, announced, () => items.map(i => i.key))
    return
  }
  const { send, held } = toAnnounce(items, seen, cached.held)
  cached.held = held
  if (!send.length || !v?.stream) return
  await update($, announced, list => [...(list ?? []), ...send.map(i => i.key)].slice(-200))
  void $.prompt.submit({ text: wakeText(v.stream.id, send, v.user) })
}

function allTasks(tasks: Task[] | undefined, out: Task[] = []): Task[] {
  for (const t of tasks ?? []) { out.push(t); allTasks(t.children, out) }
  return out
}

function currentPath(tasks: Task[] | undefined, trail: Task[] = []): Task[] | null {
  for (const t of tasks ?? []) {
    if (t.status === 'doing') return currentPath(t.children, [...trail, t]) ?? [...trail, t]
  }
  return null
}

// Only what should steer the model goes in: the workstream, the current task, a failed test and
// an answer not yet acted on. Waiting counts stay out, since every change to this text
// invalidates the prompt cache for the rest of the conversation.
function section(v: View | null): string {
  if (!v) return rules('the user')
  const s = v.stream
  if (!s) return `${rules(v.user)}\n\n${v.text}`
  const now = currentPath(s.tasks)
  const failed = allTasks(s.tasks).filter(t => t.verify?.status === 'failed')
  const answered = (s.decisions ?? []).filter(d => d.answer && !d.actedOn)
  return [
    rules(v.user),
    '',
    `This session's workstream: ${s.id}, "${s.title}". Goal: ${s.goal}`,
    `Current task: ${now ? now.map(t => `${t.id} ${t.title}`).join(' > ') : 'none marked doing'}.`,
    ...failed.map(t => `FAILED ${v.user}'s test: ${t.id} ${t.title}: ${t.verify?.note ?? ''}`),
    ...answered.map(d => `${v.user} answered ${d.id} (${d.question}): ${d.answer}`),
  ].join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.tool.register({
      name: 'tracker',
      description:
        'Read and update the workstream tracker (goal, task tree, detours, decisions for the user, work for them to test). ' +
        'Pass the CLI arguments as `args`, e.g. ["where"], ["task","review-engine","Add rule R7","--parent","T3"], ' +
        '["verified","review-engine","T3.1","--evidence","pnpm test: 48 pass; ran review on order X, limits came from the checklist"], ' +
        '["ask","review-engine","Which limit?","--opt","A: 15%","--opt","B: 30%"]. ' +
        '["help"] prints every command.',
      inputSchema: {
        type: 'object',
        properties: { args: { type: 'array', items: { type: 'string' }, description: 'tracker.js arguments' } },
        required: ['args'],
      },
      isDeferred: false,
    })
    await $.command.register({ name: 'tracker', description: 'Open the workstream tracker pane' })
    await refresh($)
    const v = await read($, view)
    if (v?.stream || v?.others.length) void $.ui.open({ id: PANE, title: 'Tracker' })
    $.clock.every(5_000, () => { void refresh($) })
    return started
  })

  on('command.run', { command: 'tracker' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: 'Tracker' })
    return { text: `Tracker pane opened. Full view: ${PAGE}` }
  })

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const args = Array.isArray(e.args) ? e.args.map(String) : []
    // The command must come first: tracker.js parses flags anywhere, so ["--json", "answer", …] would
    // otherwise slip a user-only command past the check below.
    if (args[0]?.startsWith('-')) return { deny: 'Put the command first, then its flags, e.g. ["where", "--json"].' }
    if (HUMAN_ONLY.has(args[0] ?? '')) return { deny: 'Only the user answers decisions and records tests, in the pane or the web page.' }
    const full = WITH_SESSION.has(args[0] ?? '') ? [...args, '--session', await $.session.id()] : args
    const r = await cli($, full)
    await refresh($)
    return r.exitCode === 0 ? { result: r.stdout.trim() } : { deny: r.stderr.trim() || `tracker exited ${r.exitCode}` }
  }).catch(() => ({ deny: 'The tracker tool failed to run; ~/.claude/tracker/tracker.js may be missing.' }))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const text = section(await read($, view))
    return { sections: [...composed.sections, { id: 'workstream-tracker:workstream', text, scope: 'session' as const }] }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button, Link } = elements
    // The mobile surface has no Input: there the buttons still work and free text waits for the page.
    const Input = 'Input' in elements ? elements.Input : null
    const v = await read($, view)
    const error = await read($, lastError)
    const act = (args: string[]) => async () => {
      const r = await cli($, args)
      if (r.exitCode !== 0) $.ui.toast(r.stderr.trim())
      await refresh($)
    }

    if (error) return <Text color="red">Tracker: {error}</Text>
    if (!v) return <Text dimColor>Loading…</Text>
    const s = v.stream
    const others = v.others.length > 0 && (
      <Text dimColor>
        Also waiting on you: {v.others.map(o => `${o.title} (${o.waiting})`).join(', ')}
      </Text>
    )
    const footer = <Link href={PAGE} label="Open the full tracker" />

    if (!s) {
      return (
        <Box flexDirection="column" gap={1}>
          <Text dimColor>{v.text}</Text>
          {others}
          {footer}
        </Box>
      )
    }

    const tasks = allTasks(s.tasks)
    const leaves = tasks.filter(t => !t.children?.length && t.status !== 'dropped')
    const done = leaves.filter(t => t.status === 'done' && !['needed', 'failed'].includes(t.verify?.status ?? '')).length
    const now = currentPath(s.tasks)
    const toTest = tasks.filter(t => t.verify?.status === 'needed')
    const failed = tasks.filter(t => t.verify?.status === 'failed')
    const open = (s.decisions ?? []).filter(d => !d.answer)

    const decisionRow = (d: Decision) => (
      <Box key={`d-${d.id}`} flexDirection="column">
        <Text weight="bold">{d.id} {d.question}</Text>
        {d.context && <Text dimColor>{d.context}</Text>}
        {(d.options ?? []).map(o => (
          <Button key={`${d.id}-${o.key}`} label={`${o.key}  ${o.label}`} onPress={act(['answer', s.id, d.id, o.key])} />
        ))}
        {Input && <Input key={`${d.id}-text`} placeholder="Or type an answer" submitLabel="Answer"
          onSubmit={(value: string) => { if (value.trim()) void act(['answer', s.id, d.id, value])() }} />}
      </Box>
    )

    const testRow = (t: Task) => (
      <Box key={`t-${t.id}`} flexDirection="column">
        <Text weight="bold">Test {t.id} {t.title}</Text>
        {t.verify?.why && <Text>Why you: {t.verify.why}</Text>}
        {t.verify?.where && <Text dimColor>Where: {t.verify.where}</Text>}
        {(t.verify?.steps ?? []).map((step, i) => <Text key={`${t.id}-s${i}`}>{i + 1}. {step}</Text>)}
        {t.verify?.expect && <Text dimColor>Expect: {t.verify.expect}</Text>}
        <Button key={`${t.id}-pass`} variant="primary" label="Tested ✓" onPress={act(['verify', s.id, t.id, 'passed'])} />
        {Input && <Input key={`${t.id}-fail`} placeholder="Found a problem? Describe it" submitLabel="Report"
          onSubmit={(value: string) => { if (value.trim()) void act(['verify', s.id, t.id, 'failed', value])() }} />}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text weight="bold">{s.title}  <Text dimColor>{done}/{leaves.length} done</Text></Text>
          <Text dimColor>{s.goal}</Text>
          <Text>Now: {now ? now.map(t => t.title).join(' › ') : '—'}</Text>
        </Box>
        {failed.map(t => (
          <Text key={`f-${t.id}`} color="red">✗ {t.id} {t.title}: {t.verify?.note ?? ''} (back with Claude)</Text>
        ))}
        {toTest.length + open.length === 0
          ? <Text dimColor>Nothing waiting on you here.</Text>
          : [...toTest.map(testRow), ...open.map(decisionRow)]}
        {others}
        {footer}
      </Box>
    )
  })
}
