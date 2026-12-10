import type { TypingView } from '../api/routes.ts'
import { sha256 } from '../client/ids.ts'

/**
 * How often a platform is shown typing that goes on. Slack keeps a status for two minutes, so one
 * shown again each minute never lapses while its actor keeps saying so.
 */
const SHOW_AGAIN_MS = 60_000

type Kept = TypingView & {
  /** When it ends unless its actor says so again, in ms. */
  until: number
  /** Its place among those who started, through every renewal: who started first is listed first. */
  since: number
  /** When its platforms were last shown it, or null when they're due: before the first time, and once a post there cleared them. */
  shown: number | null
  /** The platform threads that took it then. */
  targets: Promise<string[]>
}

/** Who's typing now, as `list` read it, and a way to wait for what it read to be out of date. */
export type TypingNow = {
  typing: TypingView[]
  /** Resolves once someone starts, stops, or says something else, when the next one's time runs out, after `ms`, or when `signal` aborts. */
  changed(ms: number, signal: AbortSignal): Promise<void>
}

/**
 * Who's typing on a board, kept in this process and nowhere else: never in the log, and gone with
 * the process. Each is one actor in one thread, until its time runs out or it posts there.
 */
export function typingState() {
  const kept = new Map<string, Kept>()
  /** Grows with each change a reader would see. Time running out isn't one: `changed` wakes for it. */
  let version = 0
  /** How many have started: two in the same millisecond still have an order. */
  let started = 0
  const waiting = new Set<() => void>()
  const keyOf = (thread: string, actor: string) => `${thread}\u001f${actor}`
  const changed = () => {
    version++
    for (const wake of [...waiting]) wake()
  }
  const expire = (now: number) => {
    for (const [key, entry] of kept) if (entry.until <= now) kept.delete(key)
  }

  return {
    /**
     * `typing.actor` is typing in `typing.thread` for `lease` seconds from now. `show` shows it on
     * the thread's platforms and answers those that took it: it's asked when this is new, says
     * something else, or was last shown a while ago. Otherwise the answer is what it was then.
     */
    start(typing: TypingView, lease: number, show: () => Promise<string[]>): Promise<string[]> {
      const now = Date.now()
      expire(now)
      const key = keyOf(typing.thread, typing.actor.id)
      const before = kept.get(key)
      const due = !before || before.status !== typing.status || before.shown === null || now - before.shown >= SHOW_AGAIN_MS
      const entry: Kept = {
        ...typing,
        until: now + lease * 1000,
        since: before?.since ?? ++started,
        shown: due ? now : before.shown,
        targets: due ? show() : before.targets,
      }
      kept.set(key, entry)
      // One that failed is due again, and its error is its caller's alone.
      if (due) entry.targets.catch(() => kept.get(key) === entry && (entry.shown = null))
      if (!before || before.status !== typing.status) changed()
      return entry.targets
    },

    /** `actor` posted in `thread`: it's no longer typing there. A platform clears what it showed at a post, so whoever else is typing there is due to be shown again. */
    posted(thread: string, actor: string): void {
      for (const entry of kept.values()) if (entry.thread === thread) entry.shown = null
      if (kept.delete(keyOf(thread, actor))) changed()
    },

    /** Everyone typing now, whoever started first first. */
    list(): TypingNow {
      expire(Date.now())
      const read = version
      const typing = [...kept.values()]
        .sort((a, b) => a.since - b.since)
        .map(({ until: _until, since: _since, shown: _shown, targets: _targets, ...view }) => view)
      return {
        typing,
        changed: (ms, signal) =>
          new Promise((resolve) => {
            if (version !== read || ms <= 0 || signal.aborted) return resolve()
            const now = Date.now()
            const next = Math.min(ms, ...[...kept.values()].map((entry) => entry.until - now))
            const done = () => {
              clearTimeout(timer)
              signal.removeEventListener('abort', done)
              waiting.delete(done)
              resolve()
            }
            const timer = setTimeout(done, Math.max(0, next))
            signal.addEventListener('abort', done, { once: true })
            waiting.add(done)
          }),
      }
    },
  }
}

/** The name of a list of who's typing: the same list has the same name, so a read after it waits for another. */
export const typingCursor = async (typing: readonly TypingView[]): Promise<string> => (await sha256(JSON.stringify(typing))).slice(0, 32)

/** Whether `channel` is the one `asked` names, or under it when `asked` ends in `/`: any channel when nothing's asked. */
export const typingIn = (asked: string | undefined, channel: string): boolean =>
  asked === undefined || (asked.endsWith('/') ? channel === asked.slice(0, -1) || channel.startsWith(asked) : channel === asked)
