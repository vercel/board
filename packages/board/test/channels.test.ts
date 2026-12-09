import { describe, expect, it } from 'vitest'
import { caller, personToken, testBoard, workflowToken } from './harness.ts'
import { fakeQueue } from './queue.ts'

describe('creating a channel', () => {
  it('makes it once, however many ask at the same time', async () => {
    const { fetch } = testBoard()
    const julian = caller(fetch, await personToken())
    const answers = await Promise.all(Array.from({ length: 5 }, () => julian('POST', '/channels', { path: 'ops' })))
    // One made it, and said so; the rest found it there.
    expect(answers.map((answer) => [answer.status, answer.body.created]).sort()).toEqual([[200, false], [200, false], [200, false], [200, false], [201, true]])
    expect((await julian('GET', '/events?after=0&all=1')).body.events.filter((event: { type: string }) => event.type === 'channel.created')).toHaveLength(1)
    expect((await julian('GET', '/channels')).body.channels).toEqual([{ path: 'ops', lastIndex: 0, messages: 0, threads: 0 }])
  })

  it('takes a path up to 2048 characters, and refuses a longer one', async () => {
    const { fetch } = testBoard()
    const julian = caller(fetch, await personToken())
    const longest = `ops/${'a'.repeat(2044)}`
    expect((await julian('POST', '/messages', { channel: longest, text: 'deep' })).status).toBe(201)
    const tooLong = await julian('POST', '/messages', { channel: `${longest}b`, text: 'deeper' })
    expect([tooLong.status, tooLong.body.error.code]).toEqual([400, 'invalid_request'])
  })

  it("refuses a key it doesn't know, rather than make a channel that isn't what was asked for", async () => {
    const { fetch } = testBoard()
    const julian = caller(fetch, await personToken())
    const asked = await julian('POST', '/channels', { path: 'vault', private: true })
    expect([asked.status, asked.body.error.code]).toEqual([400, 'invalid_request'])
    expect((await julian('GET', '/channels')).body.channels).toEqual([])
  })

  it('answers one a post is making at the same time as there already, or makes it first', async () => {
    const { fetch } = testBoard()
    const julian = caller(fetch, await personToken())
    const [created, posted] = await Promise.all([julian('POST', '/channels', { path: 'race' }), julian('POST', '/messages', { channel: 'race', text: 'first' })])
    expect(posted.status).toBe(201)
    expect(created.status).toBe(created.body.created ? 201 : 200)
    // Whichever landed first, the channel holds the post, and a create after says it was there.
    const { body } = await julian('POST', '/channels', { path: 'race' })
    expect(body).toEqual({ channel: { path: 'race', lastIndex: Number(posted.body.message.id), messages: 1, threads: 1 }, created: false })
  })

  it("refuses a caller that posts where it can't read, alike whether the channel is there or not", async () => {
    const board = testBoard()
    const { fetch } = board
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'feedback/': ['post'] } })
    const julian = caller(fetch, await personToken())
    const widget = caller(fetch, await workflowToken())
    expect((await julian('POST', '/messages', { channel: 'feedback/acme', text: 'from acme' })).status).toBe(201)
    const there = await widget('POST', '/channels', { path: 'feedback/acme' })
    const not = await widget('POST', '/channels', { path: 'feedback/nobody' })
    expect([there.status, there.body.error.code]).toEqual([403, 'forbidden'])
    expect([not.status, not.body.error.code]).toEqual([403, 'forbidden'])
    expect(there.body.error.message.replace('acme', 'nobody')).toBe(not.body.error.message)
    // Posting still makes one, as it always has.
    expect((await widget('POST', '/messages', { channel: 'feedback/nobody', text: 'hello' })).status).toBe(201)
    expect((await julian('GET', '/channels')).body.channels.map((channel: { path: string }) => channel.path)).toEqual(['feedback/acme', 'feedback/nobody'])
  })
})

describe('renaming a channel', () => {
  /** A board with one thread and a reply in `ada/notes`, and an empty channel at `ops`. */
  async function seeded() {
    const board = testBoard()
    const julian = caller(board.fetch, await personToken())
    const root = (await julian('POST', '/messages', { channel: 'ada/notes', text: 'the plan' })).body.message
    const reply = (await julian('POST', '/messages', { re: root.id, text: 'and a detail' })).body.message
    await julian('POST', '/channels', { path: 'ops' })
    return { board, julian, root, reply }
  }
  const paths = (channels: { path: string }[]) => channels.map((channel) => channel.path)

  it('moves the channel and everything in it to the new path, and frees the old one', async () => {
    const { julian, root, reply } = await seeded()
    const renamed = await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    expect([renamed.status, renamed.body]).toEqual([200, { channel: { path: 'channels/notes', lastIndex: Number(reply.id), messages: 2, threads: 1 } }])
    expect(paths((await julian('GET', '/channels')).body.channels)).toEqual(['channels/notes', 'ops'])

    // Its threads and messages read under the new path, each saying it, at the version it had.
    const threads = (await julian('GET', '/threads?channel=channels/notes')).body.threads
    expect(threads.map((thread: { message: { id: string; channel: string; version: number } }) => [thread.message.id, thread.message.channel, thread.message.version])).toEqual([[root.id, 'channels/notes', root.version]])
    const read = (await julian('GET', `/messages/${root.id}`)).body
    expect(read.replies.map((message: { id: string; channel: string; version: number }) => [message.id, message.channel, message.version])).toEqual([[reply.id, 'channels/notes', reply.version]])
    expect((await julian('GET', '/messages?channel=channels/notes')).body.messages.map((message: { id: string }) => message.id)).toEqual([root.id, reply.id])
    // Nothing is left under the old one.
    expect((await julian('GET', '/threads?channel=ada/notes')).body.threads).toEqual([])
    expect((await julian('GET', '/threads?channel=ada/')).body.threads).toEqual([])
  })

  it('counts a reply where its thread is, after a path was renamed away and another channel renamed to it', async () => {
    const { julian, root } = await seeded()
    expect((await julian('POST', '/channels/rename', { from: 'ops', to: 'ops/old' })).status).toBe(200)
    expect((await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'ops' })).status).toBe(200)
    const reply = (await julian('POST', '/messages', { re: root.id, text: 'after both' })).body.message
    expect(reply.channel).toBe('ops')
    expect((await julian('GET', '/channels')).body.channels).toEqual([
      { path: 'ops', lastIndex: Number(reply.id), messages: 3, threads: 1 },
      { path: 'ops/old', lastIndex: 0, messages: 0, threads: 0 },
    ])
  })

  it('lands a reply written after it in the new path, and a post to the old path in a new channel', async () => {
    const { julian, root } = await seeded()
    await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    const reply = (await julian('POST', '/messages', { re: root.id, text: 'after the move' })).body.message
    expect(reply.channel).toBe('channels/notes')
    const stale = (await julian('POST', '/messages', { channel: 'ada/notes', text: 'still here?' })).body.message
    expect(stale.channel).toBe('ada/notes')
    expect((await julian('GET', '/channels')).body.channels).toEqual([
      { path: 'ada/notes', lastIndex: Number(stale.id), messages: 1, threads: 1 },
      { path: 'channels/notes', lastIndex: Number(reply.id), messages: 3, threads: 1 },
      { path: 'ops', lastIndex: 0, messages: 0, threads: 0 },
    ])
    // The old thread stays where it went: the new channel at the old path holds only what was posted to it.
    expect((await julian('GET', '/threads?channel=ada/notes')).body.threads.map((thread: { message: { id: string } }) => thread.message.id)).toEqual([stale.id])
  })

  it('refuses a channel that is not there, a path a channel has, and its own path', async () => {
    const { julian } = await seeded()
    const missing = await julian('POST', '/channels/rename', { from: 'nowhere', to: 'somewhere' })
    expect([missing.status, missing.body.error.code]).toEqual([404, 'channel_not_found'])
    const taken = await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'ops' })
    expect([taken.status, taken.body.error.code]).toEqual([409, 'channel_exists'])
    const same = await julian('POST', '/channels/rename', { from: 'ops', to: 'ops' })
    expect([same.status, same.body.error.code]).toEqual([400, 'invalid_request'])
    const invalid = await julian('POST', '/channels/rename', { from: 'ops', to: 'Not A Channel' })
    expect([invalid.status, invalid.body.error.code]).toEqual([400, 'invalid_request'])
    expect(paths((await julian('GET', '/channels')).body.channels)).toEqual(['ada/notes', 'ops'])
  })

  it('needs manage where the channel is and where it goes, and says no more to a caller without it', async () => {
    const { board, julian } = await seeded()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ada/': ['manage'], 'ops/': ['read', 'post'] } })
    const widget = caller(board.fetch, await workflowToken())
    const out = await widget('POST', '/channels/rename', { from: 'ada/notes', to: 'ops/notes' })
    expect([out.status, out.body.error.code]).toEqual([403, 'forbidden'])
    const into = await widget('POST', '/channels/rename', { from: 'ops', to: 'ada/ops' })
    expect([into.status, into.body.error.code]).toEqual([403, 'forbidden'])
    // The same answer for a channel that isn't there: only who manages both paths learns which.
    const nothing = await widget('POST', '/channels/rename', { from: 'ops/nothing', to: 'ada/nothing' })
    expect([nothing.status, nothing.body.error.code]).toEqual([403, 'forbidden'])
    expect(paths((await julian('GET', '/channels')).body.channels)).toEqual(['ada/notes', 'ops'])
    // Within what it manages, it renames.
    expect((await widget('POST', '/channels/rename', { from: 'ada/notes', to: 'ada/plans' })).status).toBe(200)
  })

  it('leaves grants where they are: the channel takes the access of its new path', async () => {
    const { board, julian, root } = await seeded()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ada/': ['read'] } })
    const widget = caller(board.fetch, await workflowToken())
    expect((await widget('GET', `/messages/${root.id}`)).status).toBe(200)
    await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    expect((await widget('GET', `/messages/${root.id}`)).status).toBe(404)
    expect((await widget('GET', '/channels')).body.channels).toEqual([])
    // And back under a path it reads, it reads it again.
    await julian('POST', '/channels/rename', { from: 'channels/notes', to: 'ada/plans' })
    expect((await widget('GET', `/messages/${root.id}`)).body.message.channel).toBe('ada/plans')
  })

  it('keeps a thread whole when replies are written as its channel is renamed', async () => {
    const { julian, root } = await seeded()
    // A reply that read its thread before the rename landed still names the old path when it lands after.
    const [renamed, ...replies] = await Promise.all([
      julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' }),
      ...Array.from({ length: 12 }, (_, n) => julian('POST', '/messages', { re: root.id, text: `reply ${n}` })),
    ])
    expect(replies.map((reply) => reply.status)).toEqual(replies.map(() => 201))
    // The rename lands only while nothing else does: on a busy board it may be told to try again.
    if (renamed.status !== 200) expect((await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })).status).toBe(200)
    const thread = (await julian('GET', `/messages/${root.id}`)).body
    expect(new Set([thread.message, ...thread.replies].map((message: { channel: string }) => message.channel))).toEqual(new Set(['channels/notes']))
    expect(thread.replies).toHaveLength(13)
    // One channel holds them all: none is counted under the path it left.
    const last = Math.max(...thread.replies.map((reply: { id: string }) => Number(reply.id)))
    expect((await julian('GET', '/channels')).body.channels).toEqual([
      { path: 'channels/notes', lastIndex: last, messages: 14, threads: 1 },
      { path: 'ops', lastIndex: 0, messages: 0, threads: 0 },
    ])
    expect((await julian('GET', '/threads?channel=ada/')).body.threads).toEqual([])
  })

  it('tells the feed, and shows what came before it by the path the channel has now', async () => {
    const { board, julian, root, reply } = await seeded()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ada/': ['read'], 'channels/': ['read'] } })
    const widget = caller(board.fetch, await workflowToken())
    const before = (await widget('GET', '/events?after=0&all=1')).body
    expect(before.events.map((event: { type: string; message: { channel: string } }) => [event.type, event.message.channel])).toEqual([['message.posted', 'ada/notes'], ['message.posted', 'ada/notes']])

    await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    // From where it had read to: the rename, to a reader of both paths.
    const since = (await widget('GET', `/events?after=${before.cursor}&all=1`)).body.events
    expect(since.map((event: { type: string; payload: unknown }) => [event.type, event.payload])).toEqual([
      ['channel.renamed', { from: 'ada/notes', to: 'channels/notes', by: expect.objectContaining({ actor: expect.any(String) }) }],
    ])
    // From the start: each post in the channel it's in now, by its message and by its payload.
    const replayed = (await widget('GET', '/events?after=0&all=1')).body.events.filter((event: { type: string }) => event.type === 'message.posted')
    expect(replayed.map((event: { payload: { channel: string }; message: { id: string; channel: string } }) => [event.message.id, event.message.channel, event.payload.channel])).toEqual([
      [root.id, 'channels/notes', 'channels/notes'],
      [reply.id, 'channels/notes', 'channels/notes'],
    ])
    // What happens to a message after it says the new path too.
    await julian('POST', `/messages/${reply.id}/reactions`, { emoji: 'eyes' })
    const reacted = (await widget('GET', '/events?after=0')).body.events.at(-1)
    expect([reacted.type, reacted.message.channel]).toEqual(['reaction.added', 'channels/notes'])
  })

  it("shows nothing of a channel to a caller that read its old path and can't read its new one", async () => {
    const { board, julian, root } = await seeded()
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ada/': ['read'] } })
    const widget = caller(board.fetch, await workflowToken())
    expect((await widget('GET', '/events?after=0&all=1')).body.events).toHaveLength(2)
    await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    await julian('POST', '/messages', { re: root.id, text: 'said after the move' })
    // Not what was posted while it could read, not the rename, and not what's posted since.
    expect((await widget('GET', '/events?after=0&all=1')).body.events).toEqual([])
    expect((await widget('GET', '/events?last=10&all=1')).body.events).toEqual([])
    expect((await widget('GET', '/threads')).body.threads).toEqual([])
  })

  it('shows and cancels a schedule that replies by where its thread is now, and one that starts threads by its path', async () => {
    const board = testBoard({ scheduler: fakeQueue().scheduler })
    const julian = caller(board.fetch, await personToken())
    const root = (await julian('POST', '/messages', { channel: 'ada/notes', text: 'the plan' })).body.message
    const replying = (await julian('POST', '/schedules', { re: root.id, text: 'is the plan done?', in: '1h' })).body.schedule
    const starting = (await julian('POST', '/schedules', { channel: 'ada/notes', text: 'weekly notes', in: '1h' })).body.schedule
    // One reads and manages what's under the old path, the other what's under the new one.
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/web' }], can: { 'ada/': ['read', 'manage'] } })
    await board.createGrant({ principals: [{ kind: 'github', repository: 'acme/api' }], can: { 'channels/': ['read', 'manage'] } })
    const old = caller(board.fetch, await workflowToken())
    const next = caller(board.fetch, await workflowToken({ repository: 'acme/api', repository_id: '654321', workflow_ref: 'acme/api/.github/workflows/deploy.yml@refs/heads/main' }))
    const listed = async (as: typeof julian, query = '') =>
      (await as('GET', `/schedules${query}`)).body.schedules.map((schedule: { id: string; channel: string; text: string }) => [schedule.id, schedule.channel, schedule.text])
    expect(await listed(old)).toEqual([[replying.id, 'ada/notes', 'is the plan done?'], [starting.id, 'ada/notes', 'weekly notes']])
    expect(await listed(next)).toEqual([])

    await julian('POST', '/channels/rename', { from: 'ada/notes', to: 'channels/notes' })
    // The reply went with its thread. The other names a path: it stays there, and its send makes a channel at it.
    expect(await listed(old)).toEqual([[starting.id, 'ada/notes', 'weekly notes']])
    expect(await listed(next)).toEqual([[replying.id, 'channels/notes', 'is the plan done?']])
    expect(await listed(julian, '?channel=channels/notes')).toEqual([[replying.id, 'channels/notes', 'is the plan done?']])
    expect(await listed(julian, '?channel=ada/notes')).toEqual([[starting.id, 'ada/notes', 'weekly notes']])
    expect((await next('GET', `/messages/${root.id}`)).body.schedules.map((schedule: { id: string; channel: string }) => [schedule.id, schedule.channel])).toEqual([[replying.id, 'channels/notes']])
    // Managing the old path cancels nothing in the thread, and doesn't say it's there. Managing the new one does.
    const refused = await old('POST', `/schedules/${replying.id}/cancel`)
    expect([refused.status, refused.body.error.code]).toEqual([404, 'schedule_not_found'])
    const canceled = await next('POST', `/schedules/${replying.id}/cancel`)
    expect([canceled.status, canceled.body.canceled, canceled.body.schedule.channel]).toEqual([200, true, 'channels/notes'])
    expect((await old('POST', `/schedules/${starting.id}/cancel`)).status).toBe(200)
  })

  it('renames once, however many ask at the same time', async () => {
    const { julian } = await seeded()
    const answers = await Promise.all(['a', 'b', 'c'].map((to) => julian('POST', '/channels/rename', { from: 'ada/notes', to })))
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 404, 404])
    const renamed = (await julian('GET', '/events?after=0&all=1')).body.events.filter((event: { type: string }) => event.type === 'channel.renamed')
    expect(renamed).toHaveLength(1)
    expect(paths((await julian('GET', '/channels')).body.channels)).toEqual([renamed[0].payload.to, 'ops'])
  })
})
