import type { BoardEventView, EventsPage, ParsedFilters } from '../api/routes.ts'
import { runMatch } from './watch-run.ts'

/** A pull with nothing to hand out holds this long: the same long-poll `vb tail` holds. */
const WAIT_S = 25
/** A run that throws waits this long, doubling to `RETRY_MAX_MS`, as on a local board. */
const RETRY_MS = 1000
const RETRY_MAX_MS = 30_000
/** A feed that fails is read again after this long, doubling to a minute. */
const READ_AGAIN_MS = 1000
const READ_AGAIN_MAX_MS = 60_000

const describe = (error: unknown) => ((error instanceof Error ? error.message : String(error)) || 'unknown error').slice(0, 500)

export type TailOptions = {
  /** The watchers to run, by ID, each compiled: its filters, and whether it shows receipts. */
  watchers: Record<string, { filters: ParsedFilters; all: boolean }>
  /** One read of the feed, as `vb tail` makes it: from now without `after`, held up to `wait` seconds. */
  events(query: ParsedFilters & { all?: true; after?: string; wait: number }, signal: AbortSignal): Promise<EventsPage>
  /** Who watcher `id` writes as: an event by it never runs it, unless a schedule of its own posted it. */
  actorOf(id: string): Promise<string>
  /** Runs one watcher on an event; posts it makes get IDs derived from `trigger`. A throw is tried again. */
  run(id: string, event: BoardEventView, meta: { trigger: string; attempt: number }): Promise<void>
}

/**
 * Watchers run as tails in this process, for a board nothing can wake: each follows the feed from
 * the head, as `vb tail` does, and runs what it prints. A watcher sees a thread's events in order,
 * threads run side by side, and a `run` that throws waits 1 second, doubling to 30, until
 * `runMatch` gives up on it.
 */
export function tailWatchers(options: TailOptions) {
  let controller: AbortController | null = null
  const boot = crypto.randomUUID()
  let matched = 0

  /** One watcher in a shared tail group: its thread lanes and the actor it writes as. */
  type TailSub = { id: string; lanes: Map<string, Promise<void>>; own: Promise<string | null> | null }

  /**
   * Watchers whose tails ask the same filters share one tail loop: they read the feed once and
   * each runs on what it sees (skipping its own writes, in its own thread lanes). Different
   * filters stay separate: a feed view only says what a message is after an event, not whether it
   * matched before it too.
   */
  async function followGroup(query: ParsedFilters & { all?: true }, subs: TailSub[], signal: AbortSignal) {
    let after: string | undefined
    for (let pause = READ_AGAIN_MS; !signal.aborted; ) {
      let page: EventsPage
      try {
        // The first read only finds the head: a watcher sees what comes after it starts.
        page = await options.events(after === undefined ? { ...query, wait: 0 } : { ...query, after, wait: WAIT_S }, signal)
        pause = READ_AGAIN_MS
      } catch (error) {
        if (signal.aborted) return
        for (const sub of subs) console.error(`[board] watcher ${sub.id} couldn't read the board:`, describe(error))
        await sleep(pause, signal)
        pause = Math.min(pause * 2, READ_AGAIN_MAX_MS)
        continue
      }
      after = page.cursor
      for (const event of page.events) {
        for (const sub of subs) {
          const thread = event.message?.thread ?? ''
          const match = { id: `${boot}:${matched++}`, payload: { thread, event } }
          const lane = (sub.lanes.get(thread) ?? Promise.resolve()).then(async () => {
            const own = await ownOf(sub, signal)
            if (own === null) return
            // Its own writes never wake it, but for what a schedule of its own posted: that's how it asks to be woken later.
            if (event.actor?.id === own && !(event.type === 'message.posted' && event.message?.schedule)) return
            await attempts(sub.id, match, signal)
          })
          sub.lanes.set(thread, lane)
          void lane.then(() => {
            if (sub.lanes.get(thread) === lane) sub.lanes.delete(thread)
          })
        }
      }
    }
  }

  /** The actor a watcher writes as, retried on its own so a watcher that can't resolve it never stalls the rest. */
  function ownOf(sub: TailSub, signal: AbortSignal): Promise<string | null> {
    return (sub.own ??= (async () => {
      for (let pause = READ_AGAIN_MS; !signal.aborted; ) {
        try {
          return await options.actorOf(sub.id)
        } catch (error) {
          if (signal.aborted) return null
          console.error(`[board] watcher ${sub.id} couldn't resolve its actor:`, describe(error))
          await sleep(pause, signal)
          pause = Math.min(pause * 2, READ_AGAIN_MAX_MS)
        }
      }
      return null
    })())
  }

  async function attempts(id: string, match: { id: string; payload: { thread: string; event: BoardEventView } }, signal: AbortSignal) {
    const trigger = `watch:${id}:${match.id}`
    for (let attempt = 1, wait = RETRY_MS; !signal.aborted; attempt++, wait = Math.min(wait * 2, RETRY_MAX_MS)) {
      try {
        // Its failure is logged, as on a local board: there's no log here to record it in.
        await runMatch({ watcher: { id, run: (event) => options.run(id, event, { trigger, attempt }) }, match, attempt, record: async () => {} })
        return
      } catch (error) {
        console.error(`[board] watcher ${id} failed:`, error)
        await sleep(wait, signal)
      }
    }
  }

  return {
    /** Starts every watcher's tail, once. */
    start() {
      if (controller) return
      const { signal } = (controller = new AbortController())
      const groups = new Map<string, { query: ParsedFilters & { all?: true }; subs: TailSub[] }>()
      for (const [id, { filters, all }] of Object.entries(options.watchers)) {
        const key = tailKey(filters, all)
        const query = { ...filters, ...(all ? { all: true as const } : {}) }
        let group = groups.get(key)
        if (group === undefined) groups.set(key, (group = { query, subs: [] }))
        group.subs.push({ id, lanes: new Map(), own: null })
      }
      for (const { query, subs } of groups.values()) void followGroup(query, subs, signal)
    },
    /** Stops every tail, and the retries waiting. */
    close() {
      controller?.abort()
      controller = null
    },
  }
}

/** A canonical form of a watcher's label filters: key order and the values of `key=a|b` don't change what matches. */
function canonicalLabels(labels: unknown): string[] | null {
  if (!Array.isArray(labels)) return null
  return labels
    .map((label) => {
      if (!Array.isArray(label)) return JSON.stringify(label)
      const [key, values] = label as [unknown, unknown]
      return JSON.stringify([key, Array.isArray(values) ? [...values].sort() : null])
    })
    .sort()
}

/** A canonical key for a watcher's tail: the filters it asks the feed for, and whether it shows receipts. */
function tailKey(filters: ParsedFilters, all: boolean): string {
  const f = filters as { channel?: unknown; re?: unknown; by?: unknown; mentions?: unknown; label?: unknown; from?: unknown; text?: unknown }
  return JSON.stringify([f.channel ?? null, f.re ?? null, f.by ?? null, f.mentions ?? null, canonicalLabels(f.label), f.from ?? null, f.text ?? null, all])
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })
