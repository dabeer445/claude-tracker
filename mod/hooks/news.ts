import type { Task, View } from '../types'

// The user's answers and failed tests on this session's workstream that the agent has not acted on.
// A key includes the time of the answer or test, so a decision reopened and answered again, or a
// task that fails a second time, counts as news again.
export type NewsItem = { key: string; line: string }

function allTasks(tasks: Task[] | undefined, out: Task[] = []): Task[] {
  for (const t of tasks ?? []) { out.push(t); allTasks(t.children, out) }
  return out
}

export function newsItems(v: View | null): NewsItem[] {
  const s = v?.stream
  if (!s) return []
  const failed = allTasks(s.tasks)
    .filter(t => t.verify?.status === 'failed')
    .map(t => ({ key: `${s.id}:t:${t.id}:${t.verify?.at ?? ''}`, line: `- Test FAILED, ${t.id} ${t.title}: ${t.verify?.note ?? '(no note)'}` }))
  const answered = (s.decisions ?? [])
    // an answer given in chat was recorded by the agent itself (`heard`), so it is never news to it
    .filter(d => d.answer && !d.actedOn && d.via?.from !== 'chat')
    .map(d => ({ key: `${s.id}:d:${d.id}:${d.answeredAt ?? ''}`, line: `- ${d.id} (${d.question}): ${d.answer}` }))
  return [...failed, ...answered]
}

export function wakeText(workstream: string, items: NewsItem[], name: string): string {
  return [
    `[workstream tracker] ${name} just responded on ${workstream}:`,
    ...items.map(i => i.line),
    'Act on these before anything else, failed tests first. Mark each decision `acted` once done; after fixing a failed test, verify it yourself (`verified`) or ask again with `test --why` if it needs them.',
  ].join('\n')
}

// Which items to announce now. An item is held one check before it is sent, so answers given a
// few seconds apart go out as one message; `held` is the previous check's unsent keys.
export function toAnnounce(items: NewsItem[], announced: readonly string[], held: readonly string[]) {
  const fresh = items.filter(i => !announced.includes(i.key))
  const isSettled = fresh.length > 0 && fresh.every(i => held.includes(i.key))
  return { send: isSettled ? fresh : [], held: isSettled ? [] : fresh.map(i => i.key) }
}
