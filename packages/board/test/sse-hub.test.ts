import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BoardEventView, EventsPage, ParsedFilters } from '../src/api/routes.ts'
import { tailWatchers } from '../src/server/tails.ts'
import { BOARD_URL, caller, personToken, testBoard, workflowToken } from './harness.ts'

type TestBoard = ReturnType<typeof testBoard>

const opened: AbortController[] = []
const readers: { cancel: () => Promise<void> }[] = []

afterEach(async () => {
  for (const ctrl of opened.splice(0)) ctrl.abort()
  for (const reader of readers.splice(0)) await reader.cancel().catch(() => {})
})

function readStream(response: Response) {
  const reader = response.body!.getReader()
  readers.push(reader)
  const decoder = new TextDecoder()
  const chunks: Uint8Array[] = []
  let text = ''
  const until = async (needle: string, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs
    while (!text.includes(needle)) {
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`timed out waiting for ${needle}; saw ${text.slice(0, 500)}`)
      const result = await Promise.race([
        reader.read(),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), Math.max(1, left))),
      ])
      if (result === 'timeout') throw new Error(`timed out waiting for ${needle}; saw ${text.slice(0, 500)}`)
      if (result.done) throw new Error(`stream ended waiting for ${needle}; saw ${text.slice(0, 500)}`)
      chunks.push(result.value)
      text += decoder.decode(result.value, { stream: true })
    }
  }
  return { reader, chunks, get text() { return text }, until }
}

/** Opens an SSE stream, expecting it to answer 200 as a stream. */
async function open(board: TestBoard, path: string, token: string, headers: Record<string, string> = {}) {
  const ctrl = new AbortController()
  opened.push(ctrl)
  const response = await board.fetch(
    new Request(`${BOARD_URL}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream', ...headers },
      signal: ctrl.signal,
    }),
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const stream = readStream(response)
  return { ctrl, stream }
}

/** Counts a backend method's calls, e.g. the feed long-polls a page of tailers makes. */
function countBackend(board: TestBoard, method: 'events' | 'inboxEvents') {
  const backend = board.backend as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  const original = backend[method]!
  const state = { calls: 0 }
  backend[method] = function (this: unknown, ...args: unknown[]) {
    state.calls++
    return original.apply(this, args)
  }
  return { state, restore: () => void (backend[method] = original) }
}

const frameFor = (stream: ReturnType<typeof readStream>, needle: string) =>
  stream.chunks.find((chunk) => new TextDecoder().decode(chunk).includes(needle))

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('shared SSE event polling and frames', () => {
  it('shares one backend long-poll and one encoded frame across concurrent tailers with the same feed and access', async () => {
    const board = testBoard()
    const token = await personToken()
    const julian = caller(board.fetch, token)
    await julian('POST', '/messages', { channel: 'sse', text: 'seed' })
    const head = (await julian('GET', '/events?wait=0')).body.cursor as string

    const counted = countBackend(board, 'events')
    try {
      const streams = []
      for (let i = 0; i < 3; i++) {
        const { stream } = await open(board, '/events?wait=25', token)
        await stream.until(`id: ${head}\n`)
        streams.push(stream)
      }
      await sleep(50)
      // Three first pages and one shared long-poll.
      expect(counted.state.calls).toBe(4)
      counted.state.calls = 0

      await julian('POST', '/messages', { channel: 'sse', text: 'shared fanout' })
      await Promise.all(streams.map((stream) => stream.until('"text":"shared fanout"')))
      await sleep(50)
      // One page carrying the event, then at most one shared long-poll for the next.
      expect(counted.state.calls).toBeGreaterThanOrEqual(1)
      expect(counted.state.calls).toBeLessThanOrEqual(2)

      const frames = streams.map((stream) => frameFor(stream, '"text":"shared fanout"'))
      expect(frames.every((frame) => frame !== undefined)).toBe(true)
      expect(frames[1] === frames[0]).toBe(true)
      expect(frames[2] === frames[0]).toBe(true)
      const text = new TextDecoder().decode(frames[0])
      expect(text).toMatch(/^id: \d+\nevent: board\ndata: \{.*"text":"shared fanout".*\}\n\n$/)
    } finally {
      counted.restore()
    }
  }, 15_000)

  it('keeps tailers with different filters apart: only the matching one gets the event, the other a bare cursor past it', async () => {
    const board = testBoard({ streamMaxMs: 800 })
    const token = await personToken()
    const julian = caller(board.fetch, token)
    await julian('POST', '/messages', { channel: 'dev', text: 'seed' })
    const head = (await julian('GET', '/events?wait=0')).body.cursor as string

    const all = await open(board, '/events?wait=25', token)
    const devOnly = await open(board, '/events?wait=25&channel=dev', token)
    await all.stream.until(`id: ${head}\n`)
    await devOnly.stream.until(`id: ${head}\n`)
    await sleep(50)

    await julian('POST', '/messages', { channel: 'dev', text: 'in dev' })
    await Promise.all([all.stream.until('"text":"in dev"'), devOnly.stream.until('"text":"in dev"')])

    await julian('POST', '/messages', { channel: 'other', text: 'in other' })
    await all.stream.until('"text":"in other"')
    const cursor = (await julian('GET', '/events?wait=0')).body.cursor as string
    // When its held read ends, the filtered page advances the client's cursor with a bare `id:`.
    await devOnly.stream.until(`id: ${cursor}\n\n`, 3000)
    expect(devOnly.stream.text).not.toContain('"text":"in other"')
  }, 15_000)

  it('never shares an access bucket: a caller narrowed with x-board-can gets its own read and no hidden events', async () => {
    const board = testBoard()
    const token = await personToken()
    const julian = caller(board.fetch, token)
    await julian('POST', '/messages', { channel: 'dev', text: 'seed' })
    const head = (await julian('GET', '/events?wait=0')).body.cursor as string

    const counted = countBackend(board, 'events')
    try {
      const full = await open(board, '/events?wait=25', token)
      const narrowed = await open(board, '/events?wait=25', token, { 'x-board-can': 'dev/=read' })
      await full.stream.until(`id: ${head}\n`)
      await narrowed.stream.until(`id: ${head}\n`)
      await sleep(50)
      counted.state.calls = 0

      await julian('POST', '/messages', { channel: 'security', text: 'in secret' })
      await full.stream.until('"text":"in secret"')
      const secretCursor = (await julian('GET', '/events?wait=0')).body.cursor as string
      await julian('POST', '/messages', { channel: 'dev', text: 'in dev' })
      await Promise.all([full.stream.until('"text":"in dev"'), narrowed.stream.until('"text":"in dev"')])
      expect(narrowed.stream.text).not.toContain('in secret')
      const devCursor = (await julian('GET', '/events?wait=0')).body.cursor as string
      expect(Number(devCursor)).toBeGreaterThan(Number(secretCursor))
      expect(narrowed.stream.text).toContain(`id: ${devCursor}\nevent: board\n`)
      await sleep(50)
      // Two buckets, each its own long-polls (a shared bucket would be one read).
      expect(counted.state.calls).toBeGreaterThanOrEqual(3)
    } finally {
      counted.restore()
    }
  }, 15_000)

  it('keeps different callers on their own polls', async () => {
    const board = testBoard()
    const julianToken = await personToken('u_julian')
    const adaToken = await personToken('u_ada')
    const julian = caller(board.fetch, julianToken)
    await julian('POST', '/messages', { channel: 'x', text: 'seed' })
    const head = (await julian('GET', '/events?wait=0')).body.cursor as string

    const counted = countBackend(board, 'events')
    try {
      const one = await open(board, '/events?wait=25', julianToken)
      const two = await open(board, '/events?wait=25', adaToken)
      await one.stream.until(`id: ${head}\n`)
      await two.stream.until(`id: ${head}\n`)
      await sleep(50)
      counted.state.calls = 0

      await julian('POST', '/messages', { channel: 'x', text: 'for everyone' })
      await Promise.all([one.stream.until('"text":"for everyone"'), two.stream.until('"text":"for everyone"')])
      await sleep(50)
      expect(counted.state.calls).toBeGreaterThanOrEqual(2)
    } finally {
      counted.restore()
    }
  }, 15_000)

  it('aborts a shared poll with its last tailer, keeps it while another listens, and leaves nothing polling after all leave', async () => {
    const board = testBoard()
    const token = await personToken()
    const julian = caller(board.fetch, token)
    await julian('POST', '/messages', { channel: 'gone', text: 'seed' })
    const head = (await julian('GET', '/events?wait=0')).body.cursor as string

    const counted = countBackend(board, 'events')
    try {
      const a = await open(board, '/events?wait=25', token)
      await a.stream.until(`id: ${head}\n`)
      const b = await open(board, '/events?wait=25', token)
      await b.stream.until(`id: ${head}\n`)
      await sleep(50)
      // Two first pages and one shared long-poll.
      expect(counted.state.calls).toBe(3)

      // One leaves: the shared long-poll stays for the other.
      a.ctrl.abort()
      await a.stream.reader.cancel().catch(() => {})
      await sleep(50)
      await julian('POST', '/messages', { channel: 'gone', text: 'while b listens' })
      await b.stream.until('"text":"while b listens"')

      // All leave: nothing is left polling for them.
      b.ctrl.abort()
      await b.stream.reader.cancel().catch(() => {})
      await sleep(50)
      counted.state.calls = 0
      await julian('POST', '/messages', { channel: 'gone', text: 'after everyone left' })
      await sleep(100)
      expect(counted.state.calls).toBe(0)
    } finally {
      counted.restore()
    }
  }, 15_000)

  it('shares one inbox long-poll and frame across concurrent inbox tailers', async () => {
    const board = testBoard()
    const token = await personToken()
    const julian = caller(board.fetch, token)
    const message = (await julian('POST', '/messages', { channel: 'x', text: 'inbox seed' })).body.message
    const head = (await julian('GET', '/me/inbox/events?wait=0')).body.cursor as string

    const counted = countBackend(board, 'inboxEvents')
    try {
      const one = await open(board, '/me/inbox/events?wait=25', token)
      const two = await open(board, '/me/inbox/events?wait=25', token)
      await one.stream.until(`id: ${head}\n`)
      await two.stream.until(`id: ${head}\n`)
      await sleep(50)
      counted.state.calls = 0

      await julian('POST', '/me/inbox', { id: message.id })
      await Promise.all([one.stream.until('event: inbox'), two.stream.until('event: inbox')])
      await sleep(50)
      expect(counted.state.calls).toBeGreaterThanOrEqual(1)
      expect(counted.state.calls).toBeLessThanOrEqual(2)

      const frames = [one.stream, two.stream].map((stream) => frameFor(stream, 'event: inbox'))
      expect(frames.every((frame) => frame !== undefined)).toBe(true)
      expect(frames[1] === frames[0]).toBe(true)
      expect(new TextDecoder().decode(frames[0])).toMatch(/^id: \S+\nevent: inbox\ndata: \{.*\}\n\n$/)
    } finally {
      counted.restore()
    }
  }, 15_000)
})

const eventBy = (cursor: string, actor: string, extra: { schedule?: unknown; thread?: string } = {}) =>
  ({
    cursor,
    type: 'message.posted',
    createdAt: '2026-10-01T00:00:00.000Z',
    actor: { id: actor },
    message: { id: cursor, thread: extra.thread ?? cursor, text: `event ${cursor}`, ...(extra.schedule !== undefined ? { schedule: extra.schedule } : {}) },
  }) as unknown as BoardEventView

describe('shared watcher tails', () => {
  it('reads identical watcher tails once, fans events to each watcher, and keeps own-write skips, the schedule exception, and different filters apart', async () => {
    type Read = { query: ParsedFilters & { all?: true; after?: string; wait: number }; resolve: (page: EventsPage) => void }
    const pending: Read[] = []
    const reads: { channel?: string; all?: boolean; labels?: boolean }[] = []
    const ran: Record<string, BoardEventView[]> = { a: [], b: [], c: [], d: [], e: [], f: [] }
    const labels = { label: [['state', ['open', 'draft']], ['kind', null]] } as unknown as ParsedFilters
    const labelsReordered = { label: [['kind', null], ['state', ['draft', 'open']]] } as unknown as ParsedFilters
    const tails = tailWatchers({
      watchers: {
        a: { filters: { channel: 'dev' }, all: false },
        b: { filters: { channel: 'dev' }, all: false },
        c: { filters: { channel: 'other' }, all: false },
        d: { filters: { channel: 'dev' }, all: true },
        e: { filters: labels, all: false },
        f: { filters: labelsReordered, all: false },
      },
      events: (query, signal) =>
        new Promise<EventsPage>((resolve, reject) => {
          reads.push({ channel: query.channel, all: query.all, labels: query.label !== undefined })
          pending.push({ query: query as ParsedFilters & { all?: true; after?: string; wait: number }, resolve })
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
      actorOf: async (id) => `actor:${id}`,
      run: async (id, one) => {
        ran[id]!.push(one)
      },
    })
    const take = (where: (entry: Read) => boolean) => {
      const at = pending.findIndex(where)
      if (at === -1) throw new Error('no read waiting')
      return pending.splice(at, 1)[0]!
    }
    const devRead = () => take((entry) => entry.query.channel === 'dev' && !entry.query.all)
    tails.start()
    try {
      // Four groups: dev (a+b), other (c), dev with receipts (d), and the labels (e+f) in either order.
      await vi.waitFor(() => expect(pending.length).toBe(4))
      expect(reads.filter((read) => read.labels)).toHaveLength(1)
      for (const entry of pending.splice(0)) entry.resolve({ events: [], cursor: '10' })

      // Each group now long-polls once: dev's is shared by a and b.
      await vi.waitFor(() => expect(pending.length).toBe(4))
      expect(pending.filter((entry) => entry.query.channel === 'dev' && !entry.query.all)).toHaveLength(1)
      expect(pending.filter((entry) => entry.query.all)).toHaveLength(1)
      expect(pending.filter((entry) => entry.query.channel === 'other')).toHaveLength(1)
      expect(pending.filter((entry) => entry.query.label !== undefined)).toHaveLength(1)

      // An event by a's own actor wakes b, and a skips its own write.
      const first = eventBy('11', 'actor:a')
      devRead().resolve({ events: [first], cursor: '11' })
      await vi.waitFor(() => expect(ran.b).toEqual([first]))
      expect(ran.a).toEqual([])
      expect(ran.c).toEqual([])
      expect(ran.d).toEqual([])

      // Both a and b share the next dev long-poll; a schedule's post by a wakes a too.
      await vi.waitFor(() => expect(reads.filter((read) => read.channel === 'dev' && !read.all)).toHaveLength(3))
      const second = eventBy('12', 'actor:a', { schedule: { id: 's1' } })
      devRead().resolve({ events: [second], cursor: '12' })
      await vi.waitFor(() => expect(ran.a).toEqual([second]))
      expect(ran.b).toEqual([first, second])
      // Head, event 11, event 12, and the next long-poll after 12: one loop for both watchers (two would be 8).
      await vi.waitFor(() => expect(reads.filter((read) => read.channel === 'dev' && !read.all)).toHaveLength(4))

      // The labels group fans out to e and f from its one read.
      const labelsEvent = eventBy('13', 'actor:other')
      take((entry) => entry.query.label !== undefined).resolve({ events: [labelsEvent], cursor: '13' })
      await vi.waitFor(() => {
        expect(ran.e).toEqual([labelsEvent])
        expect(ran.f).toEqual([labelsEvent])
      })
      // Head, event, and the next long-poll for e and f together (separate would be 6).
      await vi.waitFor(() => expect(reads.filter((read) => read.labels)).toHaveLength(3))
    } finally {
      tails.close()
    }
  })

  it("keeps each watcher's thread lanes to itself inside a shared group", async () => {
    const pending: { query: ParsedFilters & { all?: true; after?: string; wait: number }; resolve: (page: EventsPage) => void }[] = []
    let releaseFirst: () => void = () => {}
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const ran: Record<string, string[]> = { g: [], h: [] }
    const tails = tailWatchers({
      watchers: { g: { filters: { channel: 'threads' }, all: false }, h: { filters: { channel: 'threads' }, all: false } },
      events: (query, signal) =>
        new Promise<EventsPage>((resolve, reject) => {
          pending.push({ query: query as ParsedFilters & { all?: true; after?: string; wait: number }, resolve })
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        }),
      actorOf: async (id) => `actor:${id}`,
      run: async (id, event) => {
        ran[id]!.push(event.cursor)
        if (id === 'g' && event.cursor === '21') await firstBlocked
      },
    })
    tails.start()
    try {
      await vi.waitFor(() => expect(pending.length).toBe(1))
      pending.splice(0)[0]!.resolve({ events: [], cursor: '20' })
      await vi.waitFor(() => expect(pending.length).toBe(1))
      pending.splice(0)[0]!.resolve({ events: [eventBy('21', 'actor:other', { thread: '9' }), eventBy('22', 'actor:other', { thread: '9' })], cursor: '22' })
      // h's lane on thread 9 runs both while g is still held on its first run in the same thread.
      await vi.waitFor(() => expect(ran.h).toEqual(['21', '22']))
      await vi.waitFor(() => expect(ran.g).toEqual(['21']))
      releaseFirst()
      await vi.waitFor(() => expect(ran.g).toEqual(['21', '22']))
    } finally {
      tails.close()
    }
  })
})

describe('SSE access changes and watcher actor failures', () => {
  async function grantSetup(can: Record<string, unknown>) {
    const board = testBoard()
    const julian = caller(board.fetch, await personToken())
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can } as never)
    const id = (await board.grants()).find((grant) => grant.principals.some((p) => p.kind === 'github'))!.id
    await julian('POST', '/messages', { channel: 'dev', text: 'seed' })
    await julian('POST', '/messages', { channel: 'security', text: 'seed2' })
    return { board, julian, id, token: await workflowToken() }
  }

  it('REVOKED: a stream opened after the grant shrank never sees the revoked channel, even beside an older stream', async () => {
    const { board, julian, id, token } = await grantSetup({ dev: ['read'], security: ['read'] })
    await open(board, '/events', token)
    await sleep(150)
    await board.updateGrant(id, { can: { dev: ['read'] } } as never)
    await sleep(50)
    const newer = await open(board, '/events', token)
    await sleep(150)
    await julian('POST', '/messages', { channel: 'security', text: 'TOPSECRET' })
    await julian('POST', '/messages', { channel: 'dev', text: 'after secret' })
    await newer.stream.until('"text":"after secret"')
    expect(newer.stream.text).not.toContain('TOPSECRET')
  }, 15_000)

  it('GAINED: a stream opened after the grant grew sees the new channel, even beside a stream that cannot', async () => {
    const { board, julian, id, token } = await grantSetup({ dev: ['read'] })
    const older = await open(board, '/events', token)
    await sleep(150)
    await board.updateGrant(id, { can: { dev: ['read'], security: ['read'] } } as never)
    await sleep(50)
    const newer = await open(board, '/events', token)
    await sleep(150)
    await julian('POST', '/messages', { channel: 'security', text: 'NEWCHANNEL' })
    await sleep(200)
    await julian('POST', '/messages', { channel: 'dev', text: 'later-dev' })
    await newer.stream.until('"text":"later-dev"')
    expect(newer.stream.text).toContain('NEWCHANNEL')
  }, 15_000)

  it('WATCHERS: one watcher whose actorOf keeps failing does not stop its sibling sharing the tail', async () => {
    const ran: string[] = []
    const tails = tailWatchers({
      watchers: {
        bad: { filters: { channel: 'dev' }, all: false },
        good: { filters: { channel: 'dev' }, all: false },
      },
      events: (query, signal) => {
        if (query.after === undefined) return Promise.resolve({ events: [], cursor: '1' })
        if (query.after === '1') return Promise.resolve({ events: [eventBy('2', 'x')], cursor: '2' })
        return new Promise<EventsPage>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
      },
      actorOf: async (id) => {
        if (id === 'bad') throw new Error('403')
        return id
      },
      run: async (id) => void ran.push(id),
    })
    tails.start()
    try {
      await vi.waitFor(() => expect(ran).toEqual(['good']), { timeout: 3000 })
    } finally {
      tails.close()
    }
  }, 15_000)
})
