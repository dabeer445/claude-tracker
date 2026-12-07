export type Decision = {
  id: string
  question: string
  context?: string
  options?: { key: string; label: string }[]
  answer: string | null
  answeredAt?: string | null
  actedOn?: boolean
  via?: { from: string; quote?: string }
}

export type Task = {
  id: string
  title: string
  status: 'todo' | 'doing' | 'done' | 'dropped'
  detour?: boolean
  note?: string
  children?: Task[]
  verify?: { status: 'needed' | 'passed' | 'failed'; why?: string; steps?: string[]; where?: string; expect?: string; note?: string | null; at?: string }
  verified?: { by: 'agent'; evidence: string; at: string }
}

export type Stream = {
  id: string
  title: string
  goal: string
  status: 'active' | 'paused' | 'done'
  tasks?: Task[]
  decisions?: Decision[]
}

/** What `tracker where --json` answers for this session. */
export type View = {
  /** Whose tracker this is: TRACKER_USER or the first name in git config user.name. */
  user: string
  repoPath: string | null
  repo: string
  branch: string | null
  worktree: string | null
  stream: Stream | null
  candidates: string[]
  others: { id: string; title: string; waiting: number }[]
  text: string
}

declare module 'claude-code' {
  interface PluginState {
    // announced: keys already sent to the session as a wake-up; null until the first check seeds it.
    'workstream-tracker': { view: Shaped<View | null>; error: string | null; announced: string[] | null }
  }
}
