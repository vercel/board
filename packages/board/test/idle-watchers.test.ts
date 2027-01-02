import { describe, expect, it, vi } from 'vitest'
import { BOARD_URL, caller, mount, personToken, testBoard } from './harness.ts'
import { memoryBlob } from '../src/server/blob.ts'
import { memory } from '../src/store/memory.ts'
import { sqliteDb } from '../src/store/sqlite-db.ts'
import { sqlTables } from '../src/store/sql.ts'

type Log = ReturnType<typeof memory>['log']

/** Adds `ms` to every append and read, so concurrent lanes and instances actually race. */
function slow(log: Log, ms: number, onAppend: (session: string) => void = () => {}) {
  const append = log.append
  log.append = async (sessionId, events, options) => {
    onAppend(sessionId)
    await new Promise((resolve) => setTimeout(resolve, ms))
    return append.call(log, sessionId, events, options)
  }
  const read = log.read
  log.read = async (sessionId, opts) => {
    await new Promise((resolve) => setTimeout(resolve, ms))
    return read.call(log, sessionId, opts)
  }
}

const matchedTexts = async (log: Log, session: string) =>
  (await log.read(session))
    .filter((event) => event.type === 'watch.matched')
    .map((event) => (event.payload as { event: { message: { text: string } } }).event.message.text)

describe('idle watchers', () => {
  it('skips snapshot writes and per-thread cursors when no watchers are configured or registered', async () => {
    const store = memory()
    const team = mount({ store, blob: memoryBlob(), url: BOARD_URL })
    let snapshots = 0
    const putSnapshots = store.log.putSnapshots
    store.log.putSnapshots = async (...args) => {
      snapshots += 1
      return putSnapshots(...args)
    }
    await team.createChannel('general')
    const root = await team.post('general', 'first')
    snapshots = 0
    for (let i = 0; i < 20; i++) await team.reply(root.id, `reply ${i}`)
    expect(snapshots).toBe(0)
    const cursors = await store.log.cursors('board\u001fboard')
    const lanes = cursors.filter((cursor) => cursor.consumer === 'board-watchers').map((cursor) => cursor.lane)
    expect(lanes.filter((lane) => lane?.startsWith('thread:'))).toEqual([])
  })

  it('routes a cold instance with persisted registrations to per-thread lanes and matches them', async () => {
    const shared = memory().log
    const db = sqliteDb(':memory:')
    const store = () => ({ log: shared, tables: sqlTables(db), close: async () => {} })
    const first = testBoard({ store: store() })
    const julianFirst = caller(first.fetch, await personToken())
    expect((await julianFirst('POST', '/watchers', { watch: { fix: { tail: 'feedback' } } })).status).toBe(200)

    // A second instance opens the shared store cold, after the registration is persisted.
    const second = testBoard({ store: store() })
    const julian = caller(second.fetch, await personToken())
    const one = (await julian('POST', '/messages', { channel: 'feedback', text: 'first thread' })).body.message
    const two = (await julian('POST', '/messages', { channel: 'feedback', text: 'second thread' })).body.message

    const events = await shared.read('board\u001fboard')
    const threads = events.filter((event) => event.type === 'message.posted').map((event) => (event.payload as { thread: string }).thread)
    const cursors = await shared.cursors('board\u001fboard')
    const lanes = cursors.filter((cursor) => cursor.consumer === 'board-watchers').map((cursor) => cursor.lane)
    // Two roots in two threads: two thread lanes, no shared idle lane.
    expect(new Set(lanes)).toEqual(new Set(threads.map((thread) => `thread:${thread}`)))
    expect(new Set([one.id, two.id]).size).toBe(2)

    await vi.waitFor(async () => {
      const matches = (await julian('GET', '/watchers/matches')).body.matches as { event: { message: { text: string } } }[]
      expect(matches.map((match) => match.event.message.text).sort()).toEqual(['first thread', 'second thread'])
    })
  })

  it('orders a warm idle instance’s burst when another instance registers and its lanes switch', async () => {
    const rounds = 5
    let inverted = 0
    let missed = 0
    for (let round = 0; round < rounds; round++) {
      const log = memory().log
      const watchSessions = new Set<string>()
      slow(log, 2, (session) => {
        if (session.includes('watch:@')) watchSessions.add(session)
      })
      const store = () => ({ log, tables: sqlTables(sqliteDb(':memory:')), close: async () => {} })
      // B is running and idle; A registers the first watcher.
      const b = testBoard({ store: store() })
      const a = testBoard({ store: store() })
      const ja = caller(a.fetch, await personToken())
      const jb = caller(b.fetch, await personToken())
      const roots = []
      for (let i = 0; i < 10; i++) roots.push((await jb('POST', '/messages', { channel: 'feedback', text: `root${i}` })).body.message)
      await ja('POST', '/watchers', { watch: { fix: { tail: 'feedback' } } })
      // B’s burst queues on the idle lane; its first dispatch sees the registration and switches lanes.
      const posts = []
      for (let i = 0; i < 10; i++) posts.push(jb('POST', '/messages', { re: roots[i].id, text: `t${i} first` }))
      const posted = async () => (await log.read('board\u001fboard')).filter((event) => event.type === 'message.posted').length
      while ((await posted()) < 20) await new Promise((resolve) => setTimeout(resolve, 1))
      for (let i = 0; i < 10; i++) posts.push(jb('POST', '/messages', { re: roots[i].id, text: `t${i} second` }))
      await Promise.all(posts)

      let matches: string[] = []
      for (let tries = 0; tries < 100 && matches.length < 20; tries++) {
        matches = []
        for (const session of watchSessions) matches.push(...(await matchedTexts(log, session)))
        if (matches.length < 20) await new Promise((resolve) => setTimeout(resolve, 20))
      }
      if (matches.length !== 20) {
        missed += 1
        continue
      }
      if (roots.some((_, i) => matches.indexOf(`t${i} second`) < matches.indexOf(`t${i} first`))) inverted += 1
    }
    expect({ inverted, missed }).toEqual({ inverted: 0, missed: 0 })
  }, 60_000)

  it('does not let a later thread-lane event overtake an earlier idle one waiting to retry', async () => {
    const log = memory().log
    const store = () => ({ log, tables: sqlTables(sqliteDb(':memory:')), close: async () => {} })
    const b = testBoard({ store: store() })
    const a = testBoard({ store: store() })
    const ja = caller(a.fetch, await personToken())
    const jb = caller(b.fetch, await personToken())

    const root = (await jb('POST', '/messages', { channel: 'feedback', text: 'root' })).body.message
    // Let B finish with the root while it has no watchers at all: still the idle lane.
    await b.servers[0]!.drain('board')

    // B is warm and idle when the registration lands. A registers as B's next reply is appended,
    // after B has already read the empty registry, so the reply queues on the idle lane; B's
    // match append then fails once, holding it for a retry.
    let fail = true
    let watchSession = ''
    let registered = false
    const append = log.append
    log.append = async (sessionId, events, options) => {
      if (sessionId.includes('watch:@')) {
        watchSession = sessionId
        if (fail) {
          fail = false
          throw new Error('injected store failure')
        }
      }
      if (sessionId === 'board\u001fboard' && !registered) {
        registered = true
        expect((await ja('POST', '/watchers', { watch: { fix: { tail: 'feedback' } } })).status).toBe(200)
      }
      return append.call(log, sessionId, events, options)
    }
    await jb('POST', '/messages', { re: root.id, text: 'first' })
    await vi.waitFor(async () => {
      const idle = (await log.cursors('board\u001fboard')).find((cursor) => cursor.consumer === 'board-watchers' && cursor.lane === 'idle')
      expect(idle?.failureCount).toBe(1)
      expect(idle?.claimHolder).toBeNull()
    })
    expect(watchSession).not.toBe('')

    // B knows of the registration now, so the next reply takes a thread lane. It must wait for the
    // earlier idle event’s retry instead of matching ahead of it.
    await jb('POST', '/messages', { re: root.id, text: 'second' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await matchedTexts(log, watchSession)).toEqual([])

    // Past the retry hold, a drain retries the idle event; it matches before the thread-lane one.
    await new Promise((resolve) => setTimeout(resolve, 900))
    await b.servers[0]!.drain('board')
    await vi.waitFor(async () => expect(await matchedTexts(log, watchSession)).toEqual(['first', 'second']), { timeout: 5000 })
  }, 20_000)
})
